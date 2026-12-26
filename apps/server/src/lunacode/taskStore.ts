import {
  CommandId,
  MessageId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  LunaAgentPreset,
  LunaAgentStoreError,
  LunaSquad,
} from "@t3tools/contracts/lunaAgents";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { type ServerProvider, isProviderAvailable } from "@t3tools/contracts/server";
import {
  LunaTask,
  LunaTaskId,
  LunaTaskStoreError,
  type LunaTaskAttempt,
  type LunaTaskCreateInput,
  type LunaTaskCreateResult,
  type LunaTaskDeleteResult,
  type LunaTaskExecutor,
  type LunaTaskListResult,
  type LunaTaskStartInput,
  type LunaTaskStartResult,
  type LunaTaskTransitionInput,
  type LunaTaskTransitionResult,
  type LunaTaskUpdateInput,
  type LunaTaskUpdateResult,
  type LunaTaskWorkspaceMode,
} from "@t3tools/contracts/lunaTasks";
import { buildSquadCaptainPrompt } from "@t3tools/shared/lunaSquadCompiler";
import {
  checkTaskDependencies,
  checkTaskStart,
  checkTaskTransition,
  formatSingleTaskPrompt,
} from "@t3tools/shared/lunaTasks";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ServerConfig from "../config.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { makeLunaAgentStore } from "./agentPresetStore.ts";
import {
  evaluateProviderDelegationQuota,
  formatQuotaExhaustedGuidance,
} from "./delegationQuota.ts";

const VALID_TASK_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const decodeTaskJson = Schema.decodeUnknownEffect(Schema.fromJsonString(LunaTask));
const encodeTaskJson = Schema.encodeUnknownEffect(fromJsonStringPretty(LunaTask));

export interface LunaTaskAgentLookup {
  readonly listAgents: Effect.Effect<
    { readonly agents: ReadonlyArray<LunaAgentPreset> },
    LunaAgentStoreError
  >;
  readonly getAgent: (id: string) => Effect.Effect<LunaAgentPreset | null, LunaAgentStoreError>;
  readonly listSquads: Effect.Effect<
    { readonly squads: ReadonlyArray<LunaSquad> },
    LunaAgentStoreError
  >;
}

export interface LunaTaskLaunchRuntime {
  readonly launchTask: (input: {
    readonly task: LunaTask;
    readonly executor: LunaTaskExecutor;
    readonly planOnly: boolean;
    readonly planFirst?: boolean | undefined;
    readonly workspaceMode: LunaTaskWorkspaceMode;
    readonly agentStore: LunaTaskAgentLookup;
  }) => Effect.Effect<{ readonly threadId: ThreadId }, LunaTaskStoreError>;
  readonly interruptTaskThread: (input: {
    readonly projectId?: ProjectId | undefined;
    readonly threadId: ThreadId;
    readonly reason: string;
  }) => Effect.Effect<void, never>;
}

export interface MakeLunaTaskServiceOptions {
  readonly agentStore?: LunaTaskAgentLookup | undefined;
  readonly runtime?: LunaTaskLaunchRuntime | undefined;
  readonly writeLock?: Semaphore.Semaphore | undefined;
}

function storeError(message: string): LunaTaskStoreError {
  return new LunaTaskStoreError({ message });
}

function assertValidTaskId(raw: string): Effect.Effect<LunaTaskId, LunaTaskStoreError> {
  const trimmed = raw.trim();
  if (!VALID_TASK_ID.test(trimmed)) {
    return Effect.fail(storeError(`非法任务 ID「${raw}」。仅支持字母、数字、点、下划线和短横线。`));
  }
  return Effect.succeed(LunaTaskId.make(trimmed));
}

function resolveContainedTaskPath(
  path: Path.Path,
  tasksDir: string,
  id: LunaTaskId,
): Effect.Effect<string, LunaTaskStoreError> {
  const root = path.resolve(tasksDir);
  const candidate = path.resolve(root, `${id}.json`);
  const relative = path.relative(root, candidate);
  if (relative.startsWith("..") || path.isAbsolute(relative) || relative.includes(path.sep)) {
    return Effect.fail(storeError(`任务文件路径越界：${id}`));
  }
  return Effect.succeed(candidate);
}

function dedupeIds(ids: ReadonlyArray<LunaTaskId>): Array<LunaTaskId> {
  const seen = new Set<string>();
  const out: Array<LunaTaskId> = [];
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function isSquadSwitchBlocked(prev: LunaTaskExecutor, next: LunaTaskExecutor): boolean {
  if (prev.kind === "squad" && next.kind === "squad") {
    return prev.squadId !== next.squadId;
  }
  return prev.kind === "squad" || next.kind === "squad";
}

function pickProviderDefaultModel(provider: ServerProvider): string | undefined {
  return provider.models.find((m) => m.isDefault)?.slug ?? provider.models[0]?.slug;
}

const makeDefaultTaskRuntime: Effect.Effect<LunaTaskLaunchRuntime> = Effect.gen(function* () {
  const threadLaunchOpt = yield* Effect.serviceOption(ThreadLaunch.ThreadLaunchService);
  const threadManagementOpt = yield* Effect.serviceOption(ThreadManagement.ThreadManagementService);
  const projectServiceOpt = yield* Effect.serviceOption(ProjectService.ProjectService);
  const providerRegistryOpt = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const serverSettingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const gitDriverOpt = yield* Effect.serviceOption(GitVcsDriver.GitVcsDriver);
  const randomOpt = yield* Effect.serviceOption(SecureRandom.SecureRandom);
  const nextUuid: Effect.Effect<string> = Option.match(randomOpt, {
    onSome: (random) => random.uuidV4(),
    onNone: () => Effect.sync(() => SecureRandom.uuidV4Unsafe()),
  });

  const resolveWorkspaceStrategy = Effect.fn("LunaTaskRuntime.resolveWorkspaceStrategy")(function* (
    workspaceRoot: string,
    requestedMode: LunaTaskWorkspaceMode,
  ) {
    if (requestedMode !== "worktree" || Option.isNone(gitDriverOpt)) {
      return { type: "root" as const };
    }
    const branchRes = yield* gitDriverOpt.value
      .execute({
        operation: "lunacode.taskWorktreeBranch",
        cwd: workspaceRoot,
        args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
        allowNonZeroExit: true,
        timeoutMs: 5_000,
      })
      .pipe(Effect.orElseSucceed(() => null));
    const branch = branchRes?.exitCode === 0 ? branchRes.stdout.trim() : "";
    return branch.length > 0
      ? { type: "worktree" as const, baseRef: branch }
      : { type: "root" as const };
  });

  const resolveModelAndCheckQuota = Effect.fn("LunaTaskRuntime.resolveModelAndCheckQuota")(
    function* (input: {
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
          return yield* storeError(
            `所选模型实例「${input.targetInstanceId}」不存在、未登录或尚未启用。`,
          );
        }
        const model =
          input.targetModel ??
          (input.defaultSelection?.instanceId === provider.instanceId
            ? input.defaultSelection.model
            : undefined) ??
          pickProviderDefaultModel(provider);
        if (!model) {
          return yield* storeError(
            `模型实例「${provider.displayName ?? provider.instanceId}」没有可用模型。`,
          );
        }
        const quota = evaluateProviderDelegationQuota(provider, input.now, model);
        if (quota.status === "exhausted") {
          return yield* storeError(
            formatQuotaExhaustedGuidance({
              targetProvider: provider,
              targetModel: model,
              quota,
              providers: input.providers,
              now: input.now,
            }),
          );
        }
        return {
          selection: { instanceId: provider.instanceId, model },
          provider,
        };
      }

      if (input.defaultSelection) {
        const provider = input.providers.find(
          (entry) => entry.instanceId === input.defaultSelection!.instanceId,
        );
        const model = input.targetModel ?? input.defaultSelection.model;
        if (provider) {
          const quota = evaluateProviderDelegationQuota(provider, input.now, model);
          if (quota.status === "exhausted") {
            return yield* storeError(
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
        return {
          selection: {
            instanceId: input.defaultSelection.instanceId,
            model,
          },
          provider,
        };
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
        return yield* storeError("当前没有可用或配额充足的默认模型，请先在设置中检查模型配置。");
      }
      return {
        selection: {
          instanceId: usable.instanceId,
          model: input.targetModel ?? pickProviderDefaultModel(usable)!,
        },
        provider: usable,
      };
    },
  );

  return {
    launchTask: Effect.fn("LunaTaskRuntime.launchTask")(function* (
      input: Parameters<LunaTaskLaunchRuntime["launchTask"]>[0],
    ) {
      if (
        Option.isNone(threadLaunchOpt) ||
        Option.isNone(projectServiceOpt) ||
        Option.isNone(providerRegistryOpt) ||
        Option.isNone(serverSettingsOpt)
      ) {
        return yield* storeError("当前服务上下文未初始化会话启动器。");
      }
      const projectId = input.task.projectId;
      if (!projectId) {
        return yield* storeError("请先为任务选择关联项目后再启动。");
      }
      const projectOpt = yield* projectServiceOpt.value
        .getById(projectId)
        .pipe(Effect.mapError((err) => storeError(err.message)));
      if (Option.isNone(projectOpt)) {
        return yield* storeError("关联项目不存在或已被移除，请重新选择项目。");
      }
      const project = projectOpt.value;
      const providers = yield* providerRegistryOpt.value.getProviders;
      const settings = yield* serverSettingsOpt.value.getSettings.pipe(
        Effect.mapError((err) => storeError(String(err))),
      );
      const now = yield* Clock.currentTimeMillis;
      const resolvedProjectSettings = resolveProjectSettings(
        settings,
        project.id,
        project,
      ).settings;
      const defaultSelection = resolveNewThreadModelSelection({
        defaultSelection: resolvedProjectSettings.defaultModelSelection,
        fallbackSelection: settings.fallbackModelSelection,
        providers,
        settings,
        projectId: project.id,
        now,
      }).selection;

      if (input.executor.kind === "squad") {
        const squadId = input.executor.squadId;
        const squadsList = yield* input.agentStore.listSquads.pipe(
          Effect.mapError((err) => storeError(err.message)),
        );
        const squad = squadsList.squads.find((s) => s.id === squadId) ?? null;
        if (!squad) {
          return yield* storeError("所选团队不存在或已被删除。");
        }
        if (squad.archivedAt) {
          return yield* storeError("所选团队已归档，请先恢复或更换执行者。");
        }
        const agentsList = yield* input.agentStore.listAgents.pipe(
          Effect.mapError((err) => storeError(err.message)),
        );
        const agentsById = new Map(agentsList.agents.map((agent) => [agent.id, agent]));
        const captainPreset = squad.captainAgentPresetId
          ? agentsById.get(squad.captainAgentPresetId)
          : undefined;
        const { selection } = yield* resolveModelAndCheckQuota({
          providers,
          now,
          defaultSelection,
          targetInstanceId: squad.captainProviderInstanceId ?? captainPreset?.providerInstanceId,
          targetModel: squad.captainModel ?? captainPreset?.model,
        });
        const userGoal = [
          `[任务 #${input.task.shortId}] ${input.task.title}`,
          input.task.details.trim(),
        ]
          .filter(Boolean)
          .join("\n\n");
        const prompt = buildSquadCaptainPrompt({
          squad,
          agentsById,
          userGoal,
          projectName: project.title,
          planFirst: input.planOnly || input.planFirst === true,
          previousAttempts: input.task.attempts,
        });
        const commandId = CommandId.make(yield* nextUuid);
        const messageId = MessageId.make(yield* nextUuid);
        const launched = yield* threadLaunchOpt.value
          .launch({
            commandId,
            projectId: project.id,
            title: `[团队任务] ${input.task.title}`,
            modelSelection: selection,
            runtimeMode: "approval-required",
            interactionMode: "plan",
            workspaceStrategy: { type: "root" },
            initialMessage: {
              messageId,
              text: prompt,
              attachments: [],
            },
            createdBy: "system",
            creationSource: "server",
          })
          .pipe(Effect.mapError((err) => storeError(err.message)));
        return { threadId: launched.threadId };
      }

      const preset =
        input.executor.kind === "agent" && input.executor.agentPresetId
          ? yield* input.agentStore
              .getAgent(input.executor.agentPresetId)
              .pipe(Effect.mapError((err) => storeError(err.message)))
          : null;
      if (input.executor.kind === "agent" && input.executor.agentPresetId && !preset) {
        return yield* storeError("所选智能体预设不存在或已被删除。");
      }

      const targetInstanceId =
        input.executor.kind === "agent"
          ? (input.executor.providerInstanceId ?? preset?.providerInstanceId)
          : undefined;
      const targetModel =
        input.executor.kind === "agent" ? (input.executor.model ?? preset?.model) : undefined;
      const { selection, provider } = yield* resolveModelAndCheckQuota({
        providers,
        now,
        defaultSelection,
        targetInstanceId,
        targetModel,
      });

      const readOnly = input.planOnly || preset?.accessMode === "read-only";
      const preferredRuntime: RuntimeMode = readOnly
        ? "approval-required"
        : (resolvedProjectSettings.defaultRuntimeMode ?? "full-access");
      const supported = provider?.supportedRuntimeModes;
      const runtimeMode: RuntimeMode =
        readOnly || !supported || supported.includes(preferredRuntime)
          ? preferredRuntime
          : (supported[0] ?? "full-access");
      const effectiveWsMode: LunaTaskWorkspaceMode = readOnly
        ? "root"
        : input.workspaceMode === "worktree" || preset?.isolation === "worktree"
          ? "worktree"
          : "root";
      const workspaceStrategy = yield* resolveWorkspaceStrategy(
        project.workspaceRoot,
        effectiveWsMode,
      );
      const prompt = formatSingleTaskPrompt({
        task: input.task,
        projectTitle: project.title,
        planOnly: readOnly,
        agentPrompt: preset?.prompt,
      });

      const commandId = CommandId.make(yield* nextUuid);
      const messageId = MessageId.make(yield* nextUuid);
      const launched = yield* threadLaunchOpt.value
        .launch({
          commandId,
          projectId: project.id,
          title: `[任务] ${input.task.title}`,
          modelSelection: selection,
          runtimeMode,
          interactionMode: readOnly ? "plan" : "default",
          workspaceStrategy,
          initialMessage: {
            messageId,
            text: prompt,
            attachments: [],
          },
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(Effect.mapError((err) => storeError(err.message)));
      return { threadId: launched.threadId };
    }),

    interruptTaskThread: Effect.fn("LunaTaskRuntime.interruptTaskThread")(function* (
      input: Parameters<LunaTaskLaunchRuntime["interruptTaskThread"]>[0],
    ) {
      if (Option.isNone(threadManagementOpt) || !input.projectId) {
        return;
      }
      const commandId = CommandId.make(yield* nextUuid);
      yield* threadManagementOpt.value
        .interruptThread({
          projectId: input.projectId,
          threadId: input.threadId,
          commandId,
          reason: input.reason,
        })
        .pipe(Effect.ignore);
    }),
  };
});

export const makeLunaTaskService = Effect.fn("makeLunaTaskService")(function* (
  options?: MakeLunaTaskServiceOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const agentStore: LunaTaskAgentLookup = options?.agentStore ?? (yield* makeLunaAgentStore);
  const runtime: LunaTaskLaunchRuntime = options?.runtime ?? (yield* makeDefaultTaskRuntime);
  const tasksDir = path.join(serverConfig.stateDir, "lunacode", "tasks");
  const writeLock = options?.writeLock ?? (yield* Semaphore.make(1));
  const randomOpt = yield* Effect.serviceOption(SecureRandom.SecureRandom);
  const nextUuid: Effect.Effect<string> = Option.match(randomOpt, {
    onSome: (random) => random.uuidV4(),
    onNone: () => Effect.sync(() => SecureRandom.uuidV4Unsafe()),
  });

  const writeTaskFile = Effect.fn("LunaTaskService.writeTaskFile")(function* (task: LunaTask) {
    const targetPath = yield* resolveContainedTaskPath(path, tasksDir, task.id);
    yield* fs
      .makeDirectory(tasksDir, { recursive: true })
      .pipe(Effect.mapError((err) => storeError(`无法创建任务目录：${String(err)}`)));
    const content = yield* encodeTaskJson(task).pipe(
      Effect.mapError((err) => storeError(`序列化任务失败：${String(err)}`)),
    );
    const tmpPath = `${targetPath}.tmp-${yield* nextUuid}`;
    yield* fs
      .writeFileString(tmpPath, `${content}\n`)
      .pipe(Effect.mapError((err) => storeError(`写入临时任务文件失败：${String(err)}`)));
    yield* fs
      .rename(tmpPath, targetPath)
      .pipe(Effect.mapError((err) => storeError(`替换任务文件失败：${String(err)}`)));
  });

  const readAllTasks = Effect.gen(function* () {
    const exists = yield* fs.exists(tasksDir).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return [] as Array<LunaTask>;
    }
    const entries = yield* fs
      .readDirectory(tasksDir)
      .pipe(Effect.mapError((err) => storeError(`读取任务目录失败：${String(err)}`)));
    const tasks: Array<LunaTask> = [];
    for (const entry of entries) {
      if (!entry.endsWith(".json") || entry.includes(".tmp-")) {
        continue;
      }
      const raw = yield* fs
        .readFileString(path.join(tasksDir, entry))
        .pipe(Effect.orElseSucceed(() => null));
      if (raw === null) {
        continue;
      }
      const decoded = yield* decodeTaskJson(raw).pipe(Effect.option);
      if (Option.isSome(decoded)) {
        tasks.push(decoded.value);
      }
    }
    return tasks.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
  });

  const readTaskMap = readAllTasks.pipe(
    Effect.map((tasks) => new Map(tasks.map((task) => [task.id, task]))),
  );

  const loadTaskById = Effect.fn("LunaTaskService.loadTaskById")(function* (rawId: string) {
    const id = yield* assertValidTaskId(rawId);
    const targetPath = yield* resolveContainedTaskPath(path, tasksDir, id);
    const exists = yield* fs.exists(targetPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return yield* storeError(`任务「${id}」不存在。`);
    }
    const raw = yield* fs
      .readFileString(targetPath)
      .pipe(Effect.mapError((err) => storeError(`读取任务失败：${String(err)}`)));
    return yield* decodeTaskJson(raw).pipe(
      Effect.mapError((err) => storeError(`解析任务数据失败：${String(err)}`)),
    );
  });

  const list: Effect.Effect<LunaTaskListResult, LunaTaskStoreError> = readAllTasks.pipe(
    Effect.map((tasks) => ({ directory: tasksDir, tasks })),
  );

  const create = (
    input: LunaTaskCreateInput,
  ): Effect.Effect<LunaTaskCreateResult, LunaTaskStoreError> =>
    writeLock.withPermits(1)(
      Effect.gen(function* () {
        const tasksById = yield* readTaskMap;
        const dependsOn = dedupeIds(input.dependsOn ?? []);
        const depError = checkTaskDependencies(tasksById, null, dependsOn);
        if (depError) {
          return yield* storeError(depError);
        }
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const id = LunaTaskId.make(yield* nextUuid);
        const task: LunaTask = {
          id,
          shortId: id.slice(0, 6),
          title: input.title,
          details: input.details ?? "",
          status: "pending",
          ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
          executor: input.executor ?? { kind: "unassigned" },
          dependsOn,
          launchMode: input.launchMode ?? "execute",
          workspaceMode: input.workspaceMode ?? "root",
          attempts: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        yield* writeTaskFile(task);
        return { task };
      }),
    );

  const update = (
    input: LunaTaskUpdateInput,
  ): Effect.Effect<LunaTaskUpdateResult, LunaTaskStoreError> =>
    writeLock.withPermits(1)(
      Effect.gen(function* () {
        const tasksById = yield* readTaskMap;
        const id = yield* assertValidTaskId(input.id);
        const existing = tasksById.get(id);
        if (!existing) {
          return yield* storeError(`任务「${id}」不存在。`);
        }

        if (
          input.executor !== undefined &&
          existing.status !== "pending" &&
          isSquadSwitchBlocked(existing.executor, input.executor)
        ) {
          return yield* storeError(
            "非「未执行」状态的任务不可切换执行团队，请先「重做」后再更改。",
          );
        }

        const nextDependsOn =
          input.dependsOn !== undefined ? dedupeIds(input.dependsOn) : existing.dependsOn;
        if (input.dependsOn !== undefined) {
          const depError = checkTaskDependencies(tasksById, id, nextDependsOn);
          if (depError) {
            return yield* storeError(depError);
          }
        }

        const nextProjectId =
          input.projectId === null
            ? undefined
            : input.projectId !== undefined
              ? input.projectId
              : existing.projectId;

        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const updated: LunaTask = {
          id: existing.id,
          shortId: existing.shortId,
          title: input.title ?? existing.title,
          details: input.details ?? existing.details,
          status: existing.status,
          ...(nextProjectId !== undefined ? { projectId: nextProjectId } : {}),
          executor: input.executor ?? existing.executor,
          dependsOn: nextDependsOn,
          launchMode: input.launchMode ?? existing.launchMode,
          workspaceMode: input.workspaceMode ?? existing.workspaceMode,
          ...(existing.threadId !== undefined ? { threadId: existing.threadId } : {}),
          attempts: existing.attempts,
          ...(existing.abandonReason !== undefined
            ? { abandonReason: existing.abandonReason }
            : {}),
          createdAt: existing.createdAt,
          updatedAt: nowIso,
        };
        yield* writeTaskFile(updated);
        return { task: updated };
      }),
    );

  const transition = (
    input: LunaTaskTransitionInput,
  ): Effect.Effect<LunaTaskTransitionResult, LunaTaskStoreError> =>
    writeLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = yield* loadTaskById(input.id);
        const check = checkTaskTransition(existing, input.action);
        if (!check.ok) {
          return yield* storeError(check.reason);
        }

        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const reasonTrimmed = input.reason?.trim();

        if (input.action === "redo") {
          if (existing.status === "running" && existing.threadId) {
            yield* runtime.interruptTaskThread({
              projectId: existing.projectId,
              threadId: existing.threadId,
              reason: reasonTrimmed || "任务重做，中断当前会话",
            });
          }
          const nextAttempt: LunaTaskAttempt = {
            attemptNumber: existing.attempts.length + 1,
            ...(reasonTrimmed ? { reason: reasonTrimmed } : {}),
            ...(existing.threadId !== undefined ? { threadId: existing.threadId } : {}),
            createdAt: nowIso,
          };
          const redone: LunaTask = {
            id: existing.id,
            shortId: existing.shortId,
            title: existing.title,
            details: existing.details,
            status: "pending",
            ...(existing.projectId !== undefined ? { projectId: existing.projectId } : {}),
            executor: existing.executor,
            dependsOn: existing.dependsOn,
            launchMode: existing.launchMode,
            workspaceMode: existing.workspaceMode,
            attempts: [...existing.attempts, nextAttempt],
            createdAt: existing.createdAt,
            updatedAt: nowIso,
          };
          yield* writeTaskFile(redone);
          return { task: redone };
        }

        if (input.action === "cancel" && existing.status === "running" && existing.threadId) {
          yield* runtime.interruptTaskThread({
            projectId: existing.projectId,
            threadId: existing.threadId,
            reason: reasonTrimmed || "任务已取消，中断当前会话",
          });
        }

        const nextAbandonReason =
          input.action === "cancel"
            ? reasonTrimmed || existing.abandonReason
            : input.action === "reopen"
              ? undefined
              : existing.abandonReason;

        const transitioned: LunaTask = {
          id: existing.id,
          shortId: existing.shortId,
          title: existing.title,
          details: existing.details,
          status: check.nextStatus,
          ...(existing.projectId !== undefined ? { projectId: existing.projectId } : {}),
          executor: existing.executor,
          dependsOn: existing.dependsOn,
          launchMode: existing.launchMode,
          workspaceMode: existing.workspaceMode,
          ...(existing.threadId !== undefined ? { threadId: existing.threadId } : {}),
          attempts: existing.attempts,
          ...(nextAbandonReason !== undefined ? { abandonReason: nextAbandonReason } : {}),
          createdAt: existing.createdAt,
          updatedAt: nowIso,
        };
        yield* writeTaskFile(transitioned);
        return { task: transitioned };
      }),
    );

  const start = (
    input: LunaTaskStartInput,
  ): Effect.Effect<LunaTaskStartResult, LunaTaskStoreError> =>
    writeLock.withPermits(1)(
      Effect.gen(function* () {
        const tasksById = yield* readTaskMap;
        const id = yield* assertValidTaskId(input.id);
        const existing = tasksById.get(id);
        if (!existing) {
          return yield* storeError(`任务「${id}」不存在。`);
        }

        const effectiveProjectId = input.projectId ?? existing.projectId;
        const effectiveExecutor = input.executor ?? existing.executor;
        const effectiveLaunchMode = input.launchMode ?? existing.launchMode;
        const effectiveWorkspaceMode = input.workspaceMode ?? existing.workspaceMode;

        const check = checkTaskStart(
          {
            status: existing.status,
            projectId: effectiveProjectId,
            dependsOn: existing.dependsOn,
          },
          tasksById,
        );
        if (!check.ok) {
          return yield* storeError(check.reason);
        }

        const planOnly = check.planOnly || effectiveLaunchMode === "plan";
        const taskSnapshot: LunaTask = {
          ...existing,
          ...(effectiveProjectId !== undefined ? { projectId: effectiveProjectId } : {}),
          executor: effectiveExecutor,
          launchMode: effectiveLaunchMode,
          workspaceMode: effectiveWorkspaceMode,
        };

        const launched = yield* runtime.launchTask({
          task: taskSnapshot,
          executor: effectiveExecutor,
          planOnly,
          planFirst: input.planFirst,
          workspaceMode: effectiveWorkspaceMode,
          agentStore,
        });

        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const startedTask: LunaTask = {
          id: existing.id,
          shortId: existing.shortId,
          title: existing.title,
          details: existing.details,
          status: "running",
          ...(effectiveProjectId !== undefined ? { projectId: effectiveProjectId } : {}),
          executor: effectiveExecutor,
          dependsOn: existing.dependsOn,
          launchMode: effectiveLaunchMode,
          workspaceMode: effectiveWorkspaceMode,
          threadId: launched.threadId,
          attempts: existing.attempts,
          ...(existing.abandonReason !== undefined
            ? { abandonReason: existing.abandonReason }
            : {}),
          createdAt: existing.createdAt,
          updatedAt: nowIso,
        };
        yield* writeTaskFile(startedTask);
        return { task: startedTask, threadId: launched.threadId };
      }),
    );

  const remove = (rawId: string): Effect.Effect<LunaTaskDeleteResult, LunaTaskStoreError> =>
    writeLock.withPermits(1)(
      Effect.gen(function* () {
        const id = yield* assertValidTaskId(rawId);
        const targetPath = yield* resolveContainedTaskPath(path, tasksDir, id);
        const exists = yield* fs.exists(targetPath).pipe(Effect.orElseSucceed(() => false));
        if (!exists) {
          return { deleted: false };
        }
        const existingOpt = yield* loadTaskById(id).pipe(Effect.option);
        if (
          Option.isSome(existingOpt) &&
          existingOpt.value.status === "running" &&
          existingOpt.value.threadId
        ) {
          yield* runtime.interruptTaskThread({
            projectId: existingOpt.value.projectId,
            threadId: existingOpt.value.threadId,
            reason: "任务被删除，中断当前会话",
          });
        }
        yield* fs
          .remove(targetPath)
          .pipe(Effect.mapError((err) => storeError(`删除任务文件失败：${String(err)}`)));

        const remaining = yield* readAllTasks;
        for (const task of remaining) {
          if (task.dependsOn.includes(id)) {
            yield* writeTaskFile({
              ...task,
              dependsOn: task.dependsOn.filter((depId) => depId !== id),
            });
          }
        }
        return { deleted: true };
      }),
    );

  return {
    tasksDir,
    list,
    create,
    update,
    transition,
    start,
    delete: remove,
  };
});

export type LunaTaskService = Effect.Success<ReturnType<typeof makeLunaTaskService>>;
