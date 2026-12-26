import {
  CommandId,
  MessageId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { LunaAgentPreset, LunaAgentStoreError } from "@t3tools/contracts/lunaAgents";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { type ServerProvider, isProviderAvailable } from "@t3tools/contracts/server";
import {
  LunaDiscussion,
  LunaDiscussionError,
  LunaDiscussionId,
  type LunaDiscussionAddMemberInput,
  type LunaDiscussionControlInput,
  type LunaDiscussionCreateInput,
  type LunaDiscussionGetResult,
  type LunaDiscussionListResult,
  type LunaDiscussionMember,
  type LunaDiscussionMemberInput,
  type LunaDiscussionNewTopicInput,
  type LunaDiscussionPhase,
  type LunaDiscussionRemoveMemberInput,
  type LunaDiscussionReplyInput,
  type LunaDiscussionTurn,
  type LunaDiscussionUpdateMetaInput,
} from "@t3tools/contracts/lunaDiscussions";
import { subagentResultForRun } from "@t3tools/provider-core/server/subagentProjection";
import {
  buildConclusionPrompt,
  buildMemberAliasMap,
  buildResearchInvestigatePrompt,
  buildResearchPlanPrompt,
  buildReviewInspectPrompt,
  buildReviewRoundPrompt,
  buildRoundtablePrompt,
  DEFAULT_DISCUSSION_REQUIREMENTS,
  initialPhaseForFormat,
  makeLunaDiscussionMemberThreadId,
  parseMentions,
  parseResearchAssignments,
  resolveDiscussionFormat,
  resolveHostMember,
  resolveNextStep,
} from "@t3tools/shared/lunaDiscussion";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ServerConfig from "../config.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeLunaAgentStore } from "./agentPresetStore.ts";
import {
  evaluateProviderDelegationQuota,
  formatQuotaExhaustedGuidance,
} from "./delegationQuota.ts";

const VALID_DISCUSSION_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const VALID_MEMBER_ID = /^[a-z0-9][a-z0-9._-]{0,48}$/i;
const MAX_WAIT_POLL_MS = 25 * 60 * 1_000;
const WAIT_SLICE_MS = 5_000;

const decodeDiscussionJson = Schema.decodeUnknownEffect(Schema.fromJsonString(LunaDiscussion));
const encodeDiscussionJson = Schema.encodeUnknownEffect(fromJsonStringPretty(LunaDiscussion));

export interface LunaDiscussionAgentLookup {
  readonly getAgent: (id: string) => Effect.Effect<LunaAgentPreset | null, LunaAgentStoreError>;
}

export interface LunaDiscussionTurnRunner {
  readonly runMemberTurn: (input: {
    readonly discussion: LunaDiscussion;
    readonly member: LunaDiscussionMember;
    readonly prompt: string;
    readonly resolveFullContextPrompt?: () => string;
    readonly agentStore: LunaDiscussionAgentLookup;
    readonly onAwaitingChange: (awaiting: boolean) => Effect.Effect<void, never>;
  }) => Effect.Effect<
    {
      readonly content: string;
      readonly threadId?: ThreadId;
      readonly threadRecreated?: boolean;
    },
    LunaDiscussionError
  >;
  readonly interruptMemberThread: (input: {
    readonly projectId?: ProjectId | undefined;
    readonly threadId: ThreadId;
    readonly reason: string;
  }) => Effect.Effect<void, never>;
}

export interface MakeLunaDiscussionServiceOptions {
  readonly agentStore?: LunaDiscussionAgentLookup | undefined;
  readonly runner?: LunaDiscussionTurnRunner | undefined;
}

function discError(message: string): LunaDiscussionError {
  return new LunaDiscussionError({ message });
}

function formatLaunchFailure(err: unknown): string {
  if (err && typeof err === "object") {
    const record = err as { readonly message?: unknown; readonly cause?: unknown };
    const base = typeof record.message === "string" ? record.message : String(err);
    const cause = record.cause;
    if (cause !== undefined) {
      const detail =
        cause instanceof Error
          ? cause.message
          : typeof cause === "string"
            ? cause
            : typeof (cause as { message?: unknown }).message === "string"
              ? String((cause as { message?: unknown }).message)
              : String(cause);
      if (detail && detail !== base) {
        return `${base} (${detail})`;
      }
    }
    return base;
  }
  return String(err);
}

function assertValidDiscussionId(
  raw: string,
): Effect.Effect<LunaDiscussionId, LunaDiscussionError> {
  const trimmed = raw.trim();
  if (!VALID_DISCUSSION_ID.test(trimmed)) {
    return Effect.fail(discError(`非法讨论 ID「${raw}」。`));
  }
  return Effect.succeed(LunaDiscussionId.make(trimmed));
}

function resolveContainedDiscussionPath(
  path: Path.Path,
  discussionsDir: string,
  id: LunaDiscussionId,
): Effect.Effect<string, LunaDiscussionError> {
  const root = path.resolve(discussionsDir);
  const candidate = path.resolve(root, `${id}.json`);
  const relative = path.relative(root, candidate);
  if (relative.startsWith("..") || path.isAbsolute(relative) || relative.includes(path.sep)) {
    return Effect.fail(discError(`讨论文件路径越界：${id}`));
  }
  return Effect.succeed(candidate);
}

function sanitizeMemberId(raw: string | undefined, index: number, used: Set<string>): string {
  const candidate = raw?.trim().replace(/[^a-z0-9._-]/gi, "-") ?? "";
  let base = candidate && VALID_MEMBER_ID.test(candidate) ? candidate : `member-${index + 1}`;
  let finalId = base;
  let counter = 2;
  while (used.has(finalId)) {
    finalId = `${base.slice(0, 40)}-${counter}`;
    counter += 1;
  }
  used.add(finalId);
  return finalId;
}

function buildMemberRecords(
  discussionId: LunaDiscussionId,
  inputs: ReadonlyArray<LunaDiscussionMemberInput>,
  used = new Set<string>(),
): Array<LunaDiscussionMember> {
  return inputs.map((item, idx) => {
    const id = sanitizeMemberId(item.id, idx, used);
    const stance = item.stance?.trim();
    return {
      id,
      label: item.label,
      ...(stance ? { stance } : {}),
      ...(item.agentPresetId !== undefined ? { agentPresetId: item.agentPresetId } : {}),
      ...(item.providerInstanceId !== undefined
        ? { providerInstanceId: item.providerInstanceId }
        : {}),
      ...(item.model !== undefined ? { model: item.model } : {}),
      threadId: makeLunaDiscussionMemberThreadId(discussionId, id),
      status: "idle" as const,
    };
  });
}

function withCleanMemberStatus(
  member: LunaDiscussionMember,
  status: "idle" | "speaking",
): LunaDiscussionMember {
  return {
    id: member.id,
    label: member.label,
    ...(member.stance !== undefined ? { stance: member.stance } : {}),
    ...(member.agentPresetId !== undefined ? { agentPresetId: member.agentPresetId } : {}),
    ...(member.providerInstanceId !== undefined
      ? { providerInstanceId: member.providerInstanceId }
      : {}),
    ...(member.model !== undefined ? { model: member.model } : {}),
    threadId: member.threadId,
    ...(member.lastSeenTurnId !== undefined ? { lastSeenTurnId: member.lastSeenTurnId } : {}),
    status,
  };
}

function defaultTitleFromTopic(topic: string): string {
  const firstLine = topic.trim().split(/\r?\n/)[0]?.trim() ?? "群聊讨论";
  return (firstLine.slice(0, 48) || "群聊讨论") as LunaDiscussion["title"];
}

function pickProviderDefaultModel(provider: ServerProvider): string | undefined {
  return provider.models.find((m) => m.isDefault)?.slug ?? provider.models[0]?.slug;
}

function concludingPhaseForFormat(format: LunaDiscussion["format"]): LunaDiscussionPhase {
  switch (format) {
    case "review":
      return "review_verdict";
    case "research":
      return "research_synthesizing";
    case "roundtable":
      return "concluding";
  }
}

const makeDefaultDiscussionRunner: Effect.Effect<LunaDiscussionTurnRunner> = Effect.gen(
  function* () {
    const threadLaunchOpt = yield* Effect.serviceOption(ThreadLaunch.ThreadLaunchService);
    const threadManagementOpt = yield* Effect.serviceOption(
      ThreadManagement.ThreadManagementService,
    );
    const projectServiceOpt = yield* Effect.serviceOption(ProjectService.ProjectService);
    const managedFoldersOpt = yield* Effect.serviceOption(
      ManagedProjectFolders.ManagedProjectFolders,
    );
    const providerRegistryOpt = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    const randomOpt = yield* Effect.serviceOption(SecureRandom.SecureRandom);
    const nextUuid: Effect.Effect<string> = Option.match(randomOpt, {
      onSome: (random) => random.uuidV4(),
      onNone: () => Effect.sync(() => SecureRandom.uuidV4Unsafe()),
    });

    const resolveMemberModelAndCheckQuota = Effect.fn(
      "LunaDiscussionRunner.resolveMemberModelAndCheckQuota",
    )(function* (input: {
      readonly providers: ReadonlyArray<ServerProvider>;
      readonly now: number;
      readonly defaultSelection: ModelSelection | null;
      readonly targetInstanceId?: string | undefined;
      readonly targetModel?: string | undefined;
    }) {
      if (input.targetInstanceId) {
        const provider = input.providers.find(
          (entry) => entry.instanceId === input.targetInstanceId,
        );
        if (
          !provider ||
          !provider.enabled ||
          !provider.installed ||
          !isProviderAvailable(provider) ||
          provider.auth.status === "unauthenticated"
        ) {
          return yield* discError(
            `成员模型实例「${input.targetInstanceId}」不存在、未登录或未启用。`,
          );
        }
        const model =
          input.targetModel ??
          (input.defaultSelection?.instanceId === provider.instanceId
            ? input.defaultSelection.model
            : undefined) ??
          pickProviderDefaultModel(provider);
        if (!model) {
          return yield* discError(
            `模型实例「${provider.displayName ?? provider.instanceId}」没有可用模型。`,
          );
        }
        const quota = evaluateProviderDelegationQuota(provider, input.now, model);
        if (quota.status === "exhausted") {
          return yield* discError(
            formatQuotaExhaustedGuidance({
              targetProvider: provider,
              targetModel: model,
              quota,
              providers: input.providers,
              now: input.now,
            }),
          );
        }
        return { instanceId: provider.instanceId, model };
      }

      if (input.defaultSelection) {
        const provider = input.providers.find(
          (entry) => entry.instanceId === input.defaultSelection!.instanceId,
        );
        const model = input.targetModel ?? input.defaultSelection.model;
        if (provider) {
          const quota = evaluateProviderDelegationQuota(provider, input.now, model);
          if (quota.status === "exhausted") {
            return yield* discError(
              formatQuotaExhaustedGuidance({
                targetProvider: provider,
                targetModel: model,
                quota,
                providers: input.providers,
                now: input.now,
              }),
            );
          }
        }
        return { instanceId: input.defaultSelection.instanceId, model };
      }

      const usable = input.providers.find(
        (entry) =>
          entry.enabled &&
          entry.installed &&
          isProviderAvailable(entry) &&
          entry.auth.status !== "unauthenticated" &&
          pickProviderDefaultModel(entry) !== undefined &&
          evaluateProviderDelegationQuota(entry, input.now).status !== "exhausted",
      );
      if (!usable) {
        return yield* discError("当前没有可用且额度充足的模型实例，请检查设置。");
      }
      return {
        instanceId: usable.instanceId,
        model: input.targetModel ?? pickProviderDefaultModel(usable)!,
      };
    });

    return {
      runMemberTurn: Effect.fn("LunaDiscussionRunner.runMemberTurn")(function* (
        input: Parameters<LunaDiscussionTurnRunner["runMemberTurn"]>[0],
      ) {
        if (
          Option.isNone(threadLaunchOpt) ||
          Option.isNone(threadManagementOpt) ||
          Option.isNone(providerRegistryOpt) ||
          Option.isNone(serverSettingsOpt)
        ) {
          return yield* discError("当前服务上下文未初始化会话执行引擎。");
        }

        let projectId = input.discussion.projectId;
        let projectRecord: { readonly defaultModelSelection?: ModelSelection | null } | null = null;
        if (projectId && Option.isSome(projectServiceOpt)) {
          const opt = yield* projectServiceOpt.value
            .getById(projectId)
            .pipe(Effect.mapError((err) => discError(err.message)));
          if (Option.isNone(opt)) {
            return yield* discError("关联项目不存在或已被移除。");
          }
          projectRecord = opt.value;
        } else if (!projectId) {
          if (Option.isNone(managedFoldersOpt)) {
            return yield* discError("无法分配临时讨论工作区。");
          }
          const scratch = yield* managedFoldersOpt.value.ensureScratchProject.pipe(
            Effect.mapError((err) => discError(String(err))),
          );
          projectId = scratch.projectId;
        }

        if (!projectId) {
          return yield* discError("无法解析讨论所属项目。");
        }

        const preset = input.member.agentPresetId
          ? yield* input.agentStore
              .getAgent(input.member.agentPresetId)
              .pipe(Effect.orElseSucceed(() => null))
          : null;

        const providers = yield* providerRegistryOpt.value.getProviders;
        const settings = yield* serverSettingsOpt.value.getSettings.pipe(
          Effect.mapError((err) => discError(String(err))),
        );
        const now = yield* Clock.currentTimeMillis;
        const resolvedProjectSettings = resolveProjectSettings(
          settings,
          projectId,
          projectRecord,
        ).settings;
        const defaultSelection = resolveNewThreadModelSelection({
          defaultSelection: resolvedProjectSettings.defaultModelSelection,
          fallbackSelection: settings.fallbackModelSelection,
          providers,
          settings,
          projectId,
          now,
        }).selection;

        const modelSelection = yield* resolveMemberModelAndCheckQuota({
          providers,
          now,
          defaultSelection,
          targetInstanceId: input.member.providerInstanceId ?? preset?.providerInstanceId,
          targetModel: input.member.model ?? preset?.model,
        });

        const threadManagement = threadManagementOpt.value;
        const existingShell = yield* threadManagement
          .getThreadShell(input.member.threadId)
          .pipe(Effect.orElseSucceed(() => null));

        let runId: RunId | undefined;
        let targetThreadId = input.member.threadId;
        let actualProjectId = existingShell?.projectId ?? projectId;
        const threadRecreated = !existingShell || existingShell.deletedAt !== null;

        if (threadRecreated) {
          // Tombstoned threads keep their ids in the event store, so recreate under a fresh id.
          if (existingShell?.deletedAt !== null && existingShell !== null) {
            targetThreadId = makeLunaDiscussionMemberThreadId(
              input.discussion.id,
              `${input.member.id}-${(yield* nextUuid).slice(0, 8)}`,
            );
            actualProjectId = projectId;
          }
          const effectivePrompt = input.resolveFullContextPrompt
            ? input.resolveFullContextPrompt()
            : input.prompt;
          const commandId = CommandId.make(yield* nextUuid);
          const messageId = MessageId.make(yield* nextUuid);
          const launched = yield* threadLaunchOpt.value
            .launch({
              commandId,
              threadId: targetThreadId,
              projectId,
              title: `[讨论] ${input.discussion.title} · ${input.member.label}`,
              titleRenamed: true,
              modelSelection,
              runtimeMode: "approval-required",
              interactionMode: "plan",
              workspaceStrategy: { type: "root" },
              initialMessage: {
                messageId,
                text: effectivePrompt,
                attachments: [],
              },
              createdBy: "system",
              creationSource: "server",
            })
            .pipe(Effect.mapError((err) => discError(formatLaunchFailure(err))));
          runId =
            launched.projection.runs.find((candidate) => candidate.userMessageId === messageId)
              ?.id ?? launched.projection.runs.at(-1)?.id;
        } else {
          const commandId = CommandId.make(yield* nextUuid);
          const messageId = MessageId.make(yield* nextUuid);
          const sent = yield* threadManagement
            .sendToThread({
              projectId: actualProjectId,
              threadId: targetThreadId,
              commandId,
              messageId,
              text: input.prompt,
              attachments: [],
              modelSelection,
              mode: "queue",
              createdBy: "system",
              creationSource: "server",
            })
            .pipe(Effect.mapError((err) => discError(formatLaunchFailure(err))));
          runId = sent.run.id;
        }

        if (!runId) {
          return yield* discError(`成员「${input.member.label}」未成功创建运行轮次。`);
        }

        let waitedMs = 0;
        let awaitingNotified = false;
        let finalRun: Parameters<typeof subagentResultForRun>[1] | null = null;

        while (waitedMs < MAX_WAIT_POLL_MS) {
          const waitRes = yield* threadManagement
            .waitForThread({
              projectId: actualProjectId,
              threadId: targetThreadId,
              runId,
              timeoutMs: WAIT_SLICE_MS,
            })
            .pipe(Effect.mapError((err) => discError(formatLaunchFailure(err))));
          if (!waitRes.timedOut) {
            finalRun = waitRes.run;
            break;
          }
          waitedMs += WAIT_SLICE_MS;
          const shell = yield* threadManagement
            .getThreadShell(targetThreadId)
            .pipe(Effect.orElseSucceed(() => null));
          const isAwaiting = shell?.pendingRuntimeRequest !== null;
          if (isAwaiting !== awaitingNotified) {
            awaitingNotified = isAwaiting;
            yield* input.onAwaitingChange(isAwaiting);
          }
        }

        if (awaitingNotified) {
          yield* input.onAwaitingChange(false);
        }

        if (!finalRun) {
          return yield* discError(`成员「${input.member.label}」响应超时。`);
        }

        const records = yield* threadManagement
          .getThreadRecords(targetThreadId, ["messages", "turnItems", "providerTurns"])
          .pipe(Effect.mapError((err) => discError(formatLaunchFailure(err))));

        if (finalRun.status !== "completed") {
          const errorItem = records.turnItems
            .filter((item) => item.runId === finalRun.id && item.type === "error")
            .toSorted((left, right) => right.ordinal - left.ordinal)[0];
          const detail = errorItem?.type === "error" ? errorItem.failure.message.trim() : "";
          return yield* discError(
            detail
              ? `成员「${input.member.label}」运行失败（${finalRun.status}）：${detail}`
              : `成员「${input.member.label}」运行终止（${finalRun.status}）。`,
          );
        }

        const extracted = subagentResultForRun(records, finalRun).text.trim();
        return {
          content: extracted || "（本轮未产出额外文本回复）",
          ...(targetThreadId !== input.member.threadId ? { threadId: targetThreadId } : {}),
          threadRecreated,
        };
      }),

      interruptMemberThread: Effect.fn("LunaDiscussionRunner.interruptMemberThread")(function* (
        input: Parameters<LunaDiscussionTurnRunner["interruptMemberThread"]>[0],
      ) {
        if (Option.isNone(threadManagementOpt)) {
          return;
        }
        const shell = yield* threadManagementOpt.value
          .getThreadShell(input.threadId)
          .pipe(Effect.orElseSucceed(() => null));
        const projectId = input.projectId ?? shell?.projectId;
        if (!projectId) return;
        const commandId = CommandId.make(yield* nextUuid);
        yield* threadManagementOpt.value
          .interruptThread({
            projectId,
            threadId: input.threadId,
            commandId,
            reason: input.reason,
          })
          .pipe(Effect.ignore);
      }),
    };
  },
);

export const makeLunaDiscussionService = Effect.fn("makeLunaDiscussionService")(function* (
  options?: MakeLunaDiscussionServiceOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const agentStore: LunaDiscussionAgentLookup = options?.agentStore ?? (yield* makeLunaAgentStore);
  const runner: LunaDiscussionTurnRunner = options?.runner ?? (yield* makeDefaultDiscussionRunner);
  const discussionsDir = path.join(serverConfig.stateDir, "lunacode", "discussions");
  const randomOpt = yield* Effect.serviceOption(SecureRandom.SecureRandom);
  const nextUuid: Effect.Effect<string> = Option.match(randomOpt, {
    onSome: (random) => random.uuidV4(),
    onNone: () => Effect.sync(() => SecureRandom.uuidV4Unsafe()),
  });

  const globalWriteLock = yield* Semaphore.make(1);
  const perDiscussionLocks = new Map<string, Semaphore.Semaphore>();
  const activeFibers = new Map<string, Fiber.Fiber<void, never>>();
  const runEpochs = new Map<string, number>();
  const changesPubSub = yield* PubSub.unbounded<LunaDiscussionListResult>();

  const getDiscussionLock = (id: string) => {
    let lock = perDiscussionLocks.get(id);
    if (!lock) {
      lock = Semaphore.makeUnsafe(1);
      perDiscussionLocks.set(id, lock);
    }
    return lock;
  };

  const nextEpoch = (id: string): number => {
    const next = (runEpochs.get(id) ?? 0) + 1;
    runEpochs.set(id, next);
    return next;
  };

  const currentEpoch = (id: string): number => runEpochs.get(id) ?? 0;

  const writeDiscussionFile = (
    discussion: LunaDiscussion,
  ): Effect.Effect<void, LunaDiscussionError> =>
    globalWriteLock.withPermits(1)(
      Effect.gen(function* () {
        const targetPath = yield* resolveContainedDiscussionPath(
          path,
          discussionsDir,
          discussion.id,
        );
        yield* fs
          .makeDirectory(discussionsDir, { recursive: true })
          .pipe(Effect.mapError((err) => discError(`创建讨论目录失败：${String(err)}`)));
        const content = yield* encodeDiscussionJson(discussion).pipe(
          Effect.mapError((err) => discError(`序列化讨论数据失败：${String(err)}`)),
        );
        const tmpPath = `${targetPath}.tmp-${yield* nextUuid}`;
        yield* fs
          .writeFileString(tmpPath, `${content}\n`)
          .pipe(Effect.mapError((err) => discError(`写入讨论文件失败：${String(err)}`)));
        yield* fs
          .rename(tmpPath, targetPath)
          .pipe(Effect.mapError((err) => discError(`替换讨论文件失败：${String(err)}`)));
      }),
    );

  const readAllDiscussions = Effect.gen(function* () {
    const exists = yield* fs.exists(discussionsDir).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return [] as Array<LunaDiscussion>;
    }
    const entries = yield* fs
      .readDirectory(discussionsDir)
      .pipe(Effect.mapError((err) => discError(`读取讨论目录失败：${String(err)}`)));
    const out: Array<LunaDiscussion> = [];
    for (const entry of entries) {
      if (!entry.endsWith(".json") || entry.includes(".tmp-")) continue;
      const raw = yield* fs
        .readFileString(path.join(discussionsDir, entry))
        .pipe(Effect.orElseSucceed(() => null));
      if (raw === null) continue;
      const decoded = yield* decodeDiscussionJson(raw).pipe(Effect.option);
      if (Option.isSome(decoded)) {
        out.push(decoded.value);
      }
    }
    return out.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  });

  const list: Effect.Effect<LunaDiscussionListResult, LunaDiscussionError> =
    readAllDiscussions.pipe(
      Effect.map((discussions) => ({ directory: discussionsDir, discussions })),
    );

  const notifySubscribers = Effect.gen(function* () {
    const snapshot = yield* list.pipe(Effect.option);
    if (Option.isSome(snapshot)) {
      yield* PubSub.publish(changesPubSub, snapshot.value).pipe(Effect.ignore);
    }
  });

  const loadById = Effect.fn("LunaDiscussionService.loadById")(function* (rawId: string) {
    const id = yield* assertValidDiscussionId(rawId);
    const targetPath = yield* resolveContainedDiscussionPath(path, discussionsDir, id);
    const exists = yield* fs.exists(targetPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return yield* discError(`讨论「${id}」不存在。`);
    }
    const raw = yield* fs
      .readFileString(targetPath)
      .pipe(Effect.mapError((err) => discError(`读取讨论失败：${String(err)}`)));
    return yield* decodeDiscussionJson(raw).pipe(
      Effect.mapError((err) => discError(`解析讨论数据失败：${String(err)}`)),
    );
  });

  const mutateDiscussion = (
    id: LunaDiscussionId,
    fn: (current: LunaDiscussion, nowIso: string) => LunaDiscussion,
  ): Effect.Effect<LunaDiscussion, LunaDiscussionError> =>
    getDiscussionLock(id).withPermits(1)(
      Effect.gen(function* () {
        const current = yield* loadById(id);
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const next = fn(current, nowIso);
        yield* writeDiscussionFile(next);
        yield* notifySubscribers;
        return next;
      }),
    );

  const cancelActiveRunner = Effect.fn("cancelActiveRunner")(function* (
    discussionId: LunaDiscussionId,
  ) {
    nextEpoch(discussionId);
    const fiber = activeFibers.get(discussionId);
    if (fiber) {
      activeFibers.delete(discussionId);
      yield* Fiber.interrupt(fiber).pipe(Effect.ignore);
    }
  });

  const hasMemberSpoken = (discussion: LunaDiscussion, memberId: string): boolean =>
    discussion.turns.some((turn) => turn.role === "member" && turn.memberId === memberId);

  const runParallelMemberBatch = Effect.fn("runParallelMemberBatch")(function* (input: {
    readonly discussionId: LunaDiscussionId;
    readonly epoch: number;
    readonly targets: ReadonlyArray<{
      readonly memberId: string;
      readonly tracksTranscript: boolean;
      readonly buildPrompt: (
        latest: LunaDiscussion,
        member: LunaDiscussionMember,
        options?: { readonly forceFullContext?: boolean },
      ) => string;
    }>;
  }): Effect.fn.Return<{ readonly targetsCount: number; readonly succeededCount: number }> {
    if (currentEpoch(input.discussionId) !== input.epoch) {
      return { targetsCount: input.targets.length, succeededCount: 0 };
    }
    const initial = yield* loadById(input.discussionId).pipe(Effect.option);
    if (Option.isNone(initial)) {
      return { targetsCount: input.targets.length, succeededCount: 0 };
    }

    yield* mutateDiscussion(input.discussionId, (current, nowIso) => ({
      ...current,
      members: current.members.map((m) =>
        input.targets.some((t) => t.memberId === m.id) ? withCleanMemberStatus(m, "speaking") : m,
      ),
      updatedAt: nowIso,
    })).pipe(Effect.ignore);

    let succeededCount = 0;

    yield* Effect.forEach(
      input.targets,
      (target) =>
        Effect.gen(function* () {
          if (currentEpoch(input.discussionId) !== input.epoch) return;
          const latest = yield* loadById(input.discussionId);
          const member = latest.members.find((m) => m.id === target.memberId);
          if (!member) return;
          const snapshotLastTurnId = latest.turns.at(-1)?.id;
          const prompt = target.buildPrompt(latest, member);
          const resolveFullContextPrompt = () =>
            target.buildPrompt(latest, member, { forceFullContext: true });

          const result = yield* runner
            .runMemberTurn({
              discussion: latest,
              member,
              prompt,
              resolveFullContextPrompt,
              agentStore,
              onAwaitingChange: (awaiting) =>
                mutateDiscussion(input.discussionId, (cur, nowIso) => ({
                  ...cur,
                  members: cur.members.map((m) =>
                    m.id === member.id
                      ? { ...m, status: awaiting ? ("awaiting" as const) : ("speaking" as const) }
                      : m,
                  ),
                  updatedAt: nowIso,
                })).pipe(Effect.ignore),
            })
            .pipe(Effect.result);

          if (currentEpoch(input.discussionId) !== input.epoch) return;

          if (result._tag === "Success") {
            succeededCount += 1;
            const turnId = yield* nextUuid;
            const nextThreadId = result.success.threadId;
            const nextLastSeenTurnId = target.tracksTranscript ? snapshotLastTurnId : undefined;
            const shouldClearStaleCursor =
              result.success.threadRecreated === true && nextLastSeenTurnId === undefined;
            yield* mutateDiscussion(input.discussionId, (cur, nowIso) => {
              const turn: LunaDiscussionTurn = {
                id: turnId,
                round: cur.round,
                phase: cur.phase,
                memberId: member.id,
                memberLabel: member.label,
                role: "member",
                content: result.success.content,
                createdAt: nowIso,
              };
              return {
                ...cur,
                members: cur.members.map((m) => {
                  if (m.id !== member.id) return m;
                  const baseMember = shouldClearStaleCursor
                    ? (({ lastSeenTurnId: _stale, ...rest }) => rest)(m)
                    : m;
                  return {
                    ...baseMember,
                    ...(nextThreadId ? { threadId: nextThreadId } : {}),
                    ...(nextLastSeenTurnId !== undefined
                      ? { lastSeenTurnId: nextLastSeenTurnId }
                      : {}),
                    status: "done" as const,
                  };
                }),
                turns: [...cur.turns, turn],
                updatedAt: nowIso,
              };
            });
          } else {
            const errMsg = result.failure.message;
            yield* mutateDiscussion(input.discussionId, (cur, nowIso) => ({
              ...cur,
              members: cur.members.map((m) =>
                m.id === member.id ? { ...m, status: "error" as const, error: errMsg } : m,
              ),
              updatedAt: nowIso,
            }));
          }
        }).pipe(Effect.ignore),
      { concurrency: "unbounded" },
    );

    return { targetsCount: input.targets.length, succeededCount };
  });

  const runSynthesizeConclusion = Effect.fn("runSynthesizeConclusion")(function* (
    discussionId: LunaDiscussionId,
    epoch: number,
  ) {
    if (currentEpoch(discussionId) !== epoch) return;
    const cur = yield* loadById(discussionId).pipe(Effect.option);
    if (Option.isNone(cur)) return;
    const lead = resolveHostMember(cur.value);
    if (!lead) return;

    yield* mutateDiscussion(discussionId, (d, nowIso) => ({
      ...d,
      status: "active",
      phase: concludingPhaseForFormat(d.format),
      members: d.members.map((m) => (m.id === lead.id ? withCleanMemberStatus(m, "speaking") : m)),
      updatedAt: nowIso,
    })).pipe(Effect.ignore);

    const latest = yield* loadById(discussionId);
    const leadLatest = resolveHostMember(latest);
    if (!leadLatest) return;

    const snapshotLastTurnId = latest.turns.at(-1)?.id;
    const prompt = buildConclusionPrompt({
      discussion: latest,
      synthesizer: leadLatest,
      isFirstTurnForMember: !hasMemberSpoken(latest, leadLatest.id),
      lastSeenTurnId: leadLatest.lastSeenTurnId,
    });

    const res = yield* runner
      .runMemberTurn({
        discussion: latest,
        member: leadLatest,
        prompt,
        resolveFullContextPrompt: () =>
          buildConclusionPrompt({
            discussion: latest,
            synthesizer: leadLatest,
            isFirstTurnForMember: true,
          }),
        agentStore,
        onAwaitingChange: (awaiting) =>
          mutateDiscussion(discussionId, (d, nowIso) => ({
            ...d,
            members: d.members.map((m) =>
              m.id === leadLatest.id
                ? { ...m, status: awaiting ? ("awaiting" as const) : ("speaking" as const) }
                : m,
            ),
            updatedAt: nowIso,
          })).pipe(Effect.ignore),
      })
      .pipe(Effect.result);

    if (currentEpoch(discussionId) !== epoch) return;

    if (res._tag === "Success") {
      const text = res.success.content;
      const nextThreadId = res.success.threadId;
      const shouldClearStaleCursor =
        res.success.threadRecreated === true && snapshotLastTurnId === undefined;
      const turnId = yield* nextUuid;
      yield* mutateDiscussion(discussionId, (d, nowIso) => {
        const turn: LunaDiscussionTurn = {
          id: turnId,
          round: d.round,
          phase: d.phase,
          memberId: leadLatest.id,
          memberLabel: `${leadLatest.label}（总结）`,
          role: "member",
          content: text,
          createdAt: nowIso,
        };
        return {
          ...d,
          status: "concluded",
          phase: "done",
          conclusion: text,
          members: d.members.map((m) => {
            if (m.id !== leadLatest.id) return m;
            const baseMember = shouldClearStaleCursor
              ? (({ lastSeenTurnId: _stale, ...rest }) => rest)(m)
              : m;
            return {
              ...baseMember,
              ...(nextThreadId ? { threadId: nextThreadId } : {}),
              ...(snapshotLastTurnId !== undefined ? { lastSeenTurnId: snapshotLastTurnId } : {}),
              status: "done" as const,
            };
          }),
          turns: [...d.turns, turn],
          updatedAt: nowIso,
        };
      }).pipe(Effect.ignore);
    } else {
      yield* mutateDiscussion(discussionId, (d, nowIso) => ({
        ...d,
        status: "paused",
        members: d.members.map((m) =>
          m.id === leadLatest.id
            ? { ...m, status: "error" as const, error: res.failure.message }
            : m,
        ),
        updatedAt: nowIso,
      })).pipe(Effect.ignore);
    }
  });

  const runOrchestrationLoop = Effect.fn("runOrchestrationLoop")(function* (
    discussionId: LunaDiscussionId,
    epoch: number,
    mode: "auto_continue" | "single_step",
  ) {
    while (currentEpoch(discussionId) === epoch) {
      const current = yield* loadById(discussionId).pipe(Effect.option);
      if (Option.isNone(current)) return;
      const disc = current.value;
      if (disc.status !== "active") return;

      if (disc.phase === "done") return;

      if (
        disc.phase === "concluding" ||
        disc.phase === "review_verdict" ||
        disc.phase === "research_synthesizing"
      ) {
        yield* runSynthesizeConclusion(discussionId, epoch);
        return;
      }

      let batchResult: { readonly targetsCount: number; readonly succeededCount: number } = {
        targetsCount: 0,
        succeededCount: 0,
      };
      if (disc.format === "research" && disc.phase === "research_planning") {
        const lead = resolveHostMember(disc);
        if (!lead) return;
        const investigators = disc.members.filter((m) => m.id !== lead.id);
        batchResult = yield* runParallelMemberBatch({
          discussionId,
          epoch,
          targets: [
            {
              memberId: lead.id,
              tracksTranscript: false,
              buildPrompt: (latest, member, options) =>
                buildResearchPlanPrompt({
                  discussion: latest,
                  leadMember: member,
                  investigators,
                  isFirstTurnForMember:
                    options?.forceFullContext === true || !hasMemberSpoken(latest, member.id),
                }),
            },
          ],
        });
      } else if (disc.format === "research" && disc.phase === "research_investigating") {
        const lead = resolveHostMember(disc);
        const investigators = lead ? disc.members.filter((m) => m.id !== lead.id) : disc.members;
        const planTurn = [...disc.turns]
          .reverse()
          .find((t) => t.phase === "research_planning" && t.role === "member");
        const planText = planTurn?.content ?? "";
        const aliasMap =
          disc.requirements.anonymousPeerReview === true
            ? buildMemberAliasMap(disc.members)
            : undefined;
        const assignments = parseResearchAssignments(planText, investigators, disc.topic, aliasMap);
        batchResult = yield* runParallelMemberBatch({
          discussionId,
          epoch,
          targets: investigators.map((member) => ({
            memberId: member.id,
            tracksTranscript: false,
            buildPrompt: (latest, latestMember, options) =>
              buildResearchInvestigatePrompt({
                discussion: latest,
                member: latestMember,
                assignment: assignments.get(latestMember.id) ?? disc.topic,
                planSummary: planText || disc.topic,
                isFirstTurnForMember:
                  options?.forceFullContext === true || !hasMemberSpoken(latest, latestMember.id),
              }),
          })),
        });
      } else if (disc.format === "review" && disc.phase === "review_inspecting") {
        batchResult = yield* runParallelMemberBatch({
          discussionId,
          epoch,
          targets: disc.members.map((member) => ({
            memberId: member.id,
            tracksTranscript: false,
            buildPrompt: (latest, latestMember, options) =>
              buildReviewInspectPrompt({
                discussion: latest,
                member: latestMember,
                isFirstTurnForMember:
                  options?.forceFullContext === true || !hasMemberSpoken(latest, latestMember.id),
              }),
          })),
        });
      } else if (disc.format === "review" && disc.phase === "review_round") {
        batchResult = yield* runParallelMemberBatch({
          discussionId,
          epoch,
          targets: disc.members.map((member) => ({
            memberId: member.id,
            tracksTranscript: true,
            buildPrompt: (latest, latestMember, options) =>
              buildReviewRoundPrompt({
                discussion: latest,
                member: latestMember,
                isFirstTurnForMember:
                  options?.forceFullContext === true || !hasMemberSpoken(latest, latestMember.id),
                lastSeenTurnId:
                  options?.forceFullContext === true ? undefined : latestMember.lastSeenTurnId,
              }),
          })),
        });
      } else {
        batchResult = yield* runParallelMemberBatch({
          discussionId,
          epoch,
          targets: disc.members.map((member) => ({
            memberId: member.id,
            tracksTranscript: true,
            buildPrompt: (latest, latestMember, options) =>
              buildRoundtablePrompt({
                discussion: latest,
                member: latestMember,
                isFirstTurnForMember:
                  options?.forceFullContext === true || !hasMemberSpoken(latest, latestMember.id),
                lastSeenTurnId:
                  options?.forceFullContext === true ? undefined : latestMember.lastSeenTurnId,
              }),
          })),
        });
      }

      if (currentEpoch(discussionId) !== epoch) return;
      const afterBatch = yield* loadById(discussionId).pipe(Effect.option);
      if (Option.isNone(afterBatch) || afterBatch.value.status !== "active") return;

      // Pause on total batch failure so errors surface on the current round instead of advancing rounds.
      if (batchResult.targetsCount > 0 && batchResult.succeededCount === 0) {
        yield* mutateDiscussion(discussionId, (d, nowIso) => ({
          ...d,
          status: "paused",
          updatedAt: nowIso,
        })).pipe(Effect.ignore);
        return;
      }

      const nextStep = resolveNextStep(afterBatch.value);
      if (nextStep.action === "conclude") {
        if (mode === "single_step") {
          yield* mutateDiscussion(discussionId, (d, nowIso) => ({
            ...d,
            status: "paused",
            phase: nextStep.nextPhase,
            updatedAt: nowIso,
          })).pipe(Effect.ignore);
          return;
        }
        yield* runSynthesizeConclusion(discussionId, epoch);
        return;
      }
      if (nextStep.action === "pause") {
        yield* mutateDiscussion(discussionId, (d, nowIso) => ({
          ...d,
          status: "paused",
          phase: nextStep.nextPhase,
          updatedAt: nowIso,
        })).pipe(Effect.ignore);
        return;
      }

      yield* mutateDiscussion(discussionId, (d, nowIso) => ({
        ...d,
        phase: nextStep.nextPhase,
        round: nextStep.round,
        status: mode === "single_step" ? "paused" : "active",
        updatedAt: nowIso,
      })).pipe(Effect.ignore);

      if (mode === "single_step") return;
    }
  });

  const spawnRunner = Effect.fn("spawnRunner")(function* (
    discussionId: LunaDiscussionId,
    task: (epoch: number) => Effect.Effect<void, LunaDiscussionError>,
  ) {
    yield* cancelActiveRunner(discussionId);
    const epoch = nextEpoch(discussionId);
    const fiber = yield* task(epoch).pipe(
      Effect.ignoreCause,
      Effect.ensuring(
        Effect.sync(() => {
          if (currentEpoch(discussionId) === epoch) {
            activeFibers.delete(discussionId);
          }
        }),
      ),
      Effect.forkDetach,
    );
    activeFibers.set(discussionId, fiber);
  });

  const get = (id: string): Effect.Effect<LunaDiscussionGetResult, LunaDiscussionError> =>
    loadById(id).pipe(Effect.map((discussion) => ({ discussion })));

  const create = Effect.fn("LunaDiscussionService.create")(function* (
    input: LunaDiscussionCreateInput,
  ) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const id = LunaDiscussionId.make(yield* nextUuid);
    const format = resolveDiscussionFormat(input.format, input.topic);
    const phase = initialPhaseForFormat(format);
    const members = buildMemberRecords(id, input.members);
    const resolvedHostMemberId =
      input.hostMemberId && members.some((m) => m.id === input.hostMemberId)
        ? input.hostMemberId
        : members[0]?.id;
    const discussion: LunaDiscussion = {
      id,
      title: input.title ?? defaultTitleFromTopic(input.topic),
      topic: input.topic,
      format,
      status: "active",
      phase,
      round: 1,
      maxRounds: input.maxRounds ?? 3,
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(resolvedHostMemberId !== undefined ? { hostMemberId: resolvedHostMemberId } : {}),
      requirements: input.requirements ?? DEFAULT_DISCUSSION_REQUIREMENTS,
      members,
      turns: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    yield* writeDiscussionFile(discussion);
    yield* notifySubscribers;
    yield* spawnRunner(id, (epoch) => runOrchestrationLoop(id, epoch, "auto_continue"));
    return { discussion };
  });

  const control = Effect.fn("LunaDiscussionService.control")(function* (
    input: LunaDiscussionControlInput,
  ) {
    const id = yield* assertValidDiscussionId(input.id);
    yield* loadById(id);

    if (input.action === "pause" || input.action === "stop") {
      yield* cancelActiveRunner(id);
      const current = yield* loadById(id);
      for (const member of current.members) {
        if (member.status === "speaking" || member.status === "awaiting") {
          yield* runner.interruptMemberThread({
            projectId: current.projectId,
            threadId: member.threadId,
            reason: input.action === "stop" ? "用户停止群聊讨论" : "用户暂停群聊讨论",
          });
        }
      }
      const updated = yield* mutateDiscussion(id, (d, nowIso) => ({
        ...d,
        status: "paused",
        members: d.members.map((m) =>
          m.status === "speaking" || m.status === "awaiting"
            ? { ...m, status: "idle" as const }
            : m,
        ),
        updatedAt: nowIso,
      }));
      return { discussion: updated };
    }

    if (input.action === "resume") {
      const updated = yield* mutateDiscussion(id, (d, nowIso) => ({
        ...d,
        status: "active",
        ...(d.phase === "done" ? { phase: initialPhaseForFormat(d.format) } : {}),
        updatedAt: nowIso,
      }));
      yield* spawnRunner(id, (epoch) => runOrchestrationLoop(id, epoch, "auto_continue"));
      return { discussion: updated };
    }

    if (input.action === "next_round") {
      const current = yield* loadById(id);
      const nextRoundNumber = current.phase === "done" ? current.round + 1 : current.round;
      const nextPhase =
        current.phase === "done"
          ? current.format === "review"
            ? ("review_round" as const)
            : current.format === "research"
              ? ("research_investigating" as const)
              : ("discussing" as const)
          : current.phase;
      const updated = yield* mutateDiscussion(id, (d, nowIso) => ({
        ...d,
        status: "active",
        round: nextRoundNumber,
        maxRounds: Math.max(d.maxRounds, nextRoundNumber),
        phase: nextPhase,
        updatedAt: nowIso,
      }));
      yield* spawnRunner(id, (epoch) => runOrchestrationLoop(id, epoch, "single_step"));
      return { discussion: updated };
    }

    // conclude
    const updated = yield* mutateDiscussion(id, (d, nowIso) => ({
      ...d,
      status: "active",
      phase: concludingPhaseForFormat(d.format),
      updatedAt: nowIso,
    }));
    yield* spawnRunner(id, (epoch) => runSynthesizeConclusion(id, epoch));
    return { discussion: updated };
  });

  const reply = Effect.fn("LunaDiscussionService.reply")(function* (
    input: LunaDiscussionReplyInput,
  ) {
    const id = yield* assertValidDiscussionId(input.id);
    yield* cancelActiveRunner(id);

    const turnId = yield* nextUuid;
    const updated = yield* mutateDiscussion(id, (d, nowIso) => {
      const turn: LunaDiscussionTurn = {
        id: turnId,
        round: d.round,
        phase: d.phase,
        memberLabel: "发起人",
        role: "user",
        content: input.content,
        createdAt: nowIso,
      };
      return {
        ...d,
        status: "active",
        turns: [...d.turns, turn],
        updatedAt: nowIso,
      };
    });

    const explicitTargets =
      input.mentionMemberIds && input.mentionMemberIds.length > 0
        ? input.mentionMemberIds
        : parseMentions(input.content, updated.members);
    const targetMembers =
      explicitTargets.length > 0
        ? updated.members.filter((m) => explicitTargets.includes(m.id))
        : updated.members;

    yield* spawnRunner(id, (epoch) =>
      Effect.gen(function* () {
        yield* runParallelMemberBatch({
          discussionId: id,
          epoch,
          targets: targetMembers.map((m) => ({
            memberId: m.id,
            tracksTranscript: true,
            buildPrompt: (latest, latestMember, options) =>
              buildRoundtablePrompt({
                discussion: latest,
                member: latestMember,
                isFirstTurnForMember:
                  options?.forceFullContext === true || !hasMemberSpoken(latest, latestMember.id),
                lastSeenTurnId:
                  options?.forceFullContext === true ? undefined : latestMember.lastSeenTurnId,
                userInterjection: input.content,
              }),
          })),
        });
        if (currentEpoch(id) !== epoch) return;
        yield* mutateDiscussion(id, (d, nowIso) => ({
          ...d,
          status: d.conclusion ? "concluded" : "paused",
          updatedAt: nowIso,
        })).pipe(Effect.ignore);
      }),
    );

    return { discussion: updated };
  });

  const newTopic = Effect.fn("LunaDiscussionService.newTopic")(function* (
    input: LunaDiscussionNewTopicInput,
  ) {
    const id = yield* assertValidDiscussionId(input.id);
    yield* cancelActiveRunner(id);

    const dividerTurnId = yield* nextUuid;
    const updated = yield* mutateDiscussion(id, (d, nowIso) => {
      const format = resolveDiscussionFormat(input.format, input.topic);
      const phase = initialPhaseForFormat(format);
      const nextRound = d.round + 1;
      const dividerTurn: LunaDiscussionTurn = {
        id: dividerTurnId,
        round: nextRound,
        phase,
        memberLabel: "系统",
        role: "system",
        content: `切换新议题：${input.topic}`,
        createdAt: nowIso,
      };
      return {
        id: d.id,
        title: d.title,
        topic: input.topic,
        format,
        status: "active",
        phase,
        round: nextRound,
        maxRounds: nextRound + 2,
        ...(d.projectId !== undefined ? { projectId: d.projectId } : {}),
        ...(d.hostMemberId !== undefined ? { hostMemberId: d.hostMemberId } : {}),
        requirements: input.requirements ?? d.requirements,
        members: d.members.map((m) => withCleanMemberStatus(m, "idle")),
        turns: [...d.turns, dividerTurn],
        createdAt: d.createdAt,
        updatedAt: nowIso,
      };
    });

    yield* spawnRunner(id, (epoch) => runOrchestrationLoop(id, epoch, "auto_continue"));
    return { discussion: updated };
  });

  const updateMeta = (
    input: LunaDiscussionUpdateMetaInput,
  ): Effect.Effect<{ readonly discussion: LunaDiscussion }, LunaDiscussionError> =>
    assertValidDiscussionId(input.id).pipe(
      Effect.flatMap((id) =>
        mutateDiscussion(id, (d, nowIso) => ({
          ...d,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.maxRounds !== undefined ? { maxRounds: input.maxRounds } : {}),
          ...(input.requirements !== undefined ? { requirements: input.requirements } : {}),
          updatedAt: nowIso,
        })),
      ),
      Effect.map((discussion) => ({ discussion })),
    );

  const addMember = Effect.fn("LunaDiscussionService.addMember")(function* (
    input: LunaDiscussionAddMemberInput,
  ) {
    const id = yield* assertValidDiscussionId(input.id);
    const current = yield* loadById(id);
    if (current.members.length >= 5) {
      return yield* discError("群聊最多支持 5 位成员。");
    }
    const used = new Set(current.members.map((m) => m.id));
    const [added] = buildMemberRecords(id, [input.member], used);
    if (!added) {
      return yield* discError("无法构建新成员记录。");
    }
    const updated = yield* mutateDiscussion(id, (d, nowIso) => ({
      ...d,
      members: [...d.members, added],
      updatedAt: nowIso,
    }));
    return { discussion: updated };
  });

  const removeMember = Effect.fn("LunaDiscussionService.removeMember")(function* (
    input: LunaDiscussionRemoveMemberInput,
  ) {
    const id = yield* assertValidDiscussionId(input.id);
    const current = yield* loadById(id);
    if (current.members.length <= 2) {
      return yield* discError("群聊至少需要保留 2 位成员。");
    }
    const target = current.members.find((m) => m.id === input.memberId);
    if (!target) {
      return yield* discError("要移除的成员不存在。");
    }
    yield* runner.interruptMemberThread({
      projectId: current.projectId,
      threadId: target.threadId,
      reason: "成员已从群聊移除",
    });
    const updated = yield* mutateDiscussion(id, (d, nowIso) => {
      const remainingMembers = d.members.filter((m) => m.id !== input.memberId);
      const nextHostMemberId =
        d.hostMemberId === input.memberId ? remainingMembers[0]?.id : d.hostMemberId;
      return {
        ...d,
        ...(nextHostMemberId !== undefined ? { hostMemberId: nextHostMemberId } : {}),
        members: remainingMembers,
        updatedAt: nowIso,
      };
    });
    return { discussion: updated };
  });

  const remove = Effect.fn("LunaDiscussionService.delete")(function* (rawId: string) {
    const id = yield* assertValidDiscussionId(rawId);
    yield* cancelActiveRunner(id);
    const targetPath = yield* resolveContainedDiscussionPath(path, discussionsDir, id);
    const exists = yield* fs.exists(targetPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return { deleted: false };
    }
    const existingOpt = yield* loadById(id).pipe(Effect.option);
    if (Option.isSome(existingOpt)) {
      for (const member of existingOpt.value.members) {
        yield* runner.interruptMemberThread({
          projectId: existingOpt.value.projectId,
          threadId: member.threadId,
          reason: "群聊讨论已删除",
        });
      }
    }
    yield* globalWriteLock.withPermits(1)(
      fs
        .remove(targetPath)
        .pipe(Effect.mapError((err) => discError(`删除讨论失败：${String(err)}`))),
    );
    yield* notifySubscribers;
    return { deleted: true };
  });

  const reconcile = Effect.fn("LunaDiscussionService.reconcile")(function* () {
    const all = yield* readAllDiscussions.pipe(Effect.orElseSucceed(() => []));
    let changed = false;
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    for (const disc of all) {
      const hasLiveMember = disc.members.some(
        (m) => m.status === "speaking" || m.status === "awaiting",
      );
      if (disc.status === "active" || hasLiveMember) {
        changed = true;
        const next: LunaDiscussion = {
          ...disc,
          status: disc.status === "active" ? "paused" : disc.status,
          members: disc.members.map((m) =>
            m.status === "speaking" || m.status === "awaiting"
              ? { ...m, status: "idle" as const }
              : m,
          ),
          updatedAt: nowIso,
        };
        yield* writeDiscussionFile(next).pipe(Effect.ignore);
      }
    }
    if (changed) {
      yield* notifySubscribers;
    }
  });

  const subscribeList = (): Stream.Stream<LunaDiscussionListResult, LunaDiscussionError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changesPubSub);
        return Stream.concat(
          Stream.fromEffect(list),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => list)),
        );
      }),
    );

  return {
    discussionsDir,
    list,
    subscribeList,
    get,
    create,
    control,
    reply,
    newTopic,
    updateMeta,
    addMember,
    removeMember,
    delete: remove,
    reconcile,
  };
});

export type LunaDiscussionService = Effect.Success<ReturnType<typeof makeLunaDiscussionService>>;
