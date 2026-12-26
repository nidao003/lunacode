import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import type { LunaAgentAccessMode } from "@t3tools/contracts/lunaAgents";
import { OrchestrationDispatchCommandError } from "@t3tools/contracts/orchestrationDispatch";
import type {
  OrchestrationV2DelegateTaskInput,
  OrchestrationV2DelegateTaskResult,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
} from "@t3tools/contracts/orchestrationV2";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { parseLunaAgentMarkdown } from "@t3tools/shared/lunaAgentMarkdown";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import type * as DocumentText from "../provider/DocumentText.ts";
import * as ServerConfig from "../config.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../orchestration-v2/ThreadMessageIntake.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  evaluateProviderDelegationQuota,
  formatQuotaExhaustedGuidance,
} from "./delegationQuota.ts";

const isOrchestrationDispatchCommandError = Schema.is(OrchestrationDispatchCommandError);
const SAFE_PRESET_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

function toDispatchError(
  cause: unknown,
  fallbackMessage: string,
): OrchestrationDispatchCommandError {
  if (isOrchestrationDispatchCommandError(cause)) {
    return cause;
  }
  const detail = userFacingDispatchErrorMessage(cause);
  return new OrchestrationDispatchCommandError({
    message: detail ?? fallbackMessage,
    cause,
  });
}

export function formatUserDelegatedTaskPrompt(input: {
  readonly task: string;
  readonly role?: OrchestrationV2DelegateTaskInput["role"] | undefined;
  readonly accessMode?: LunaAgentAccessMode | undefined;
  readonly agentName?: string | undefined;
  readonly agentPrompt?: string | undefined;
}): string {
  const trimmedTask = input.task.trim();
  const hasRichAgentContext =
    input.accessMode !== undefined ||
    (input.agentName !== undefined && input.agentName.trim().length > 0) ||
    (input.agentPrompt !== undefined && input.agentPrompt.trim().length > 0);
  if (!hasRichAgentContext) {
    if (!input.role || input.role === "general") {
      return trimmedTask;
    }
    return `[Role: ${input.role}]\n${trimmedTask}`;
  }

  const parts: Array<string> = [];
  if (input.accessMode === "read-only") {
    parts.push("[只读边界：仅限调研、搜索与审查，严禁修改工作区文件或执行有副作用的写入命令。]");
  }
  if (input.agentName && input.agentName.trim().length > 0) {
    parts.push(`[Agent: ${input.agentName.trim()}]`);
  } else if (input.role && input.role !== "general") {
    parts.push(`[Role: ${input.role}]`);
  }
  if (input.agentPrompt && input.agentPrompt.trim().length > 0) {
    parts.push(input.agentPrompt.trim());
  }
  parts.push(trimmedTask);
  return parts.join("\n\n");
}

const loadStoredPreset = Effect.fn("LunaUserDelegation.loadStoredPreset")(function* (
  agentPresetId: string | undefined,
) {
  if (!agentPresetId || !SAFE_PRESET_ID.test(agentPresetId) || agentPresetId.includes("..")) {
    return null;
  }
  const config = yield* ServerConfig.ServerConfig;
  if (typeof config.stateDir !== "string" || config.stateDir.length === 0) {
    return null;
  }
  const fs = yield* FileSystem.FileSystem;
  const filePath = `${config.stateDir}/lunacode/agents/${agentPresetId}.md`;
  const exists = yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => false));
  if (!exists) return null;
  const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => null));
  if (raw === null) return null;
  return parseLunaAgentMarkdown(raw, { fallbackId: agentPresetId });
});

/**
 * User-triggered single-subagent delegation from the chat composer dialog.
 * Validates parent state, enforces cached local quota guards (zero network probes),
 * and dispatches `delegated_task.request` through the orchestration pipeline.
 */
export const delegateTaskFromUser = Effect.fn("LunaUserDelegation.delegateTask")(function* (
  input: OrchestrationV2DelegateTaskInput,
  sender: { readonly managesProviders: boolean } = { managesProviders: true },
): Effect.fn.Return<
  OrchestrationV2DelegateTaskResult,
  OrchestrationDispatchCommandError,
  | ThreadManagementService.ThreadManagementService
  | ThreadLaunchService.ThreadLaunchService
  | ProviderRegistry.ProviderRegistry
  | ServerSettings.ServerSettingsService
  | FileSystem.FileSystem
  | ServerConfig.ServerConfig
  | DocumentText.DocumentText
> {
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;

  const parent = yield* threadManagement
    .getThreadProjection(input.parentThreadId)
    .pipe(Effect.mapError((cause) => toDispatchError(cause, "无法读取当前会话信息。")));

  if (parent.thread.archivedAt !== null || parent.thread.deletedAt !== null) {
    return yield* new OrchestrationDispatchCommandError({
      message: "当前会话已归档或删除，无法委派子代理。",
    });
  }

  const parentRun =
    ThreadManagementService.latestActiveRun(parent) ??
    [...parent.runs].reverse().find((run) => run.rootNodeId !== null);
  if (parentRun === undefined || parentRun.rootNodeId === null) {
    return yield* new OrchestrationDispatchCommandError({
      message: "请先在当前会话发送首条消息后再委派子代理。",
    });
  }

  const isReplay = yield* threadManagement
    .hasReceipt(input.commandId)
    .pipe(Effect.orElseSucceed(() => false));

  if (!isReplay) {
    const providers = yield* providerRegistry.getProviders;
    const targetProvider = providers.find(
      (candidate) => candidate.instanceId === input.modelSelection.instanceId,
    );
    if (targetProvider !== undefined) {
      const now = yield* Clock.currentTimeMillis;
      const quota = evaluateProviderDelegationQuota(
        targetProvider,
        now,
        input.modelSelection.model,
      );
      if (quota.status === "exhausted") {
        const settings = yield* serverSettings.getSettings.pipe(
          Effect.orElseSucceed(() => undefined),
        );
        const eligibleInstanceIds = new Set(
          providers
            .filter(
              (candidate) =>
                settings === undefined ||
                resolveProjectProviderInstanceEnabled(
                  settings,
                  parent.thread.projectId,
                  candidate.instanceId,
                ),
            )
            .map((candidate) => candidate.instanceId),
        );
        return yield* new OrchestrationDispatchCommandError({
          message: formatQuotaExhaustedGuidance({
            targetProvider,
            targetModel: input.modelSelection.model,
            quota,
            providers,
            now,
            eligibleInstanceIds,
          }),
        });
      }
    }
  }

  const storedPreset = yield* loadStoredPreset(input.agentPresetId);
  const effectiveAccessMode: LunaAgentAccessMode | undefined =
    storedPreset?.accessMode === "read-only" || input.accessMode === "read-only"
      ? "read-only"
      : (input.accessMode ?? storedPreset?.accessMode);

  let workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy | undefined;
  if (input.isolation === "worktree" && effectiveAccessMode !== "read-only" && !isReplay) {
    const isNonGit = yield* threadLaunch.isNonGitProject(parent.thread.projectId);
    workspaceStrategy = isNonGit
      ? { type: "worktree", baseRef: "HEAD" }
      : {
          type: "worktree",
          baseRef: parent.thread.branch ?? "HEAD",
          startFromOrigin: false,
        };
    yield* threadLaunch
      .checkWorktreeBase({
        commandId: input.commandId,
        projectId: parent.thread.projectId,
        workspaceStrategy,
      })
      .pipe(Effect.mapError((cause) => toDispatchError(cause, "隔离 Worktree 基础分支检查失败。")));
  }

  const effectiveRuntimeMode =
    effectiveAccessMode === "read-only" ? "approval-required" : parent.thread.runtimeMode;
  const effectiveInteractionMode =
    effectiveAccessMode === "read-only" ? "plan" : parent.thread.interactionMode;
  const effectiveAgentName = input.agentName ?? storedPreset?.name;
  const effectiveAgentPrompt =
    input.agentPrompt !== undefined ? input.agentPrompt : storedPreset?.prompt;

  const taskPrompt = TrimmedNonEmptyString.make(
    formatUserDelegatedTaskPrompt({
      task: input.task,
      role: input.role ?? storedPreset?.delegationRole,
      accessMode: effectiveAccessMode,
      agentName: effectiveAgentName,
      agentPrompt: effectiveAgentPrompt,
    }),
  );

  const effectiveTitle =
    input.title ??
    (effectiveAgentName && effectiveAgentName.trim().length > 0
      ? TrimmedNonEmptyString.make(effectiveAgentName.trim())
      : undefined);

  return yield* Effect.uninterruptible(
    Effect.gen(function* () {
      const dispatchResult = yield* ThreadMessageIntake.dispatchCommand(
        {
          type: "delegated_task.request",
          createdBy: "user",
          creationSource: input.creationSource ?? "web",
          commandId: input.commandId,
          parentThreadId: input.parentThreadId,
          parentRunId: parentRun.id,
          parentNodeId: parentRun.rootNodeId!,
          task: taskPrompt,
          ...(effectiveTitle === undefined ? {} : { title: effectiveTitle }),
          modelSelection: input.modelSelection,
          runtimeMode: effectiveRuntimeMode,
          interactionMode: effectiveInteractionMode,
          ...(workspaceStrategy === undefined ? {} : { workspaceStrategy }),
          completionWake: "always",
        },
        sender,
      ).pipe(Effect.mapError((cause) => toDispatchError(cause, "创建委派子代理失败。")));

      const taskEvent = dispatchResult.storedEvents.find(
        (stored) =>
          stored.event.type === "subagent.updated" && stored.event.payload.origin === "app_owned",
      );
      if (
        taskEvent?.event.type !== "subagent.updated" ||
        taskEvent.event.payload.childThreadId === null
      ) {
        return yield* new OrchestrationDispatchCommandError({
          message: "委派命令未返回子代理会话标识。",
        });
      }

      const taskId = taskEvent.event.payload.id;
      const childThreadId = taskEvent.event.payload.childThreadId;
      const childRunEvent = dispatchResult.storedEvents.find(
        (stored) => stored.event.type === "run.created" && stored.event.threadId === childThreadId,
      );
      if (
        childRunEvent?.event.type === "run.created" &&
        childRunEvent.event.payload.workspacePreparation !== undefined
      ) {
        yield* threadLaunch.prepareRun({
          commandId: input.commandId,
          threadId: childThreadId,
          runId: childRunEvent.event.payload.id,
        });
      }

      return {
        taskId,
        childThreadId,
        sequence: dispatchResult.sequence,
      } satisfies OrchestrationV2DelegateTaskResult;
    }),
  );
});
