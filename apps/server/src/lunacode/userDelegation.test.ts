import { CommandId, NodeId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { delegateTaskFromUser, formatUserDelegatedTaskPrompt } from "./userDelegation.ts";

const NOW_ISO = "2026-12-04T12:00:00.000Z";
const FUTURE_RESET = "2026-12-04T15:00:00.000Z";

function makeProvider(
  instanceId: string,
  driver: string,
  usageLimits?: ServerProvider["usageLimits"],
): ServerProvider {
  return {
    driver: ProviderDriverKind.make(driver),
    instanceId: ProviderInstanceId.make(instanceId),
    displayName: instanceId,
    status: "ready",
    enabled: true,
    installed: true,
    version: null,
    auth: { status: "authenticated" },
    checkedAt: "2026-12-04T11:55:00.000Z",
    models: [{ slug: "default-model", name: "Default Model", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
    ...(usageLimits ? { usageLimits } : {}),
  };
}

function makeParentProjection(options: {
  readonly runs: OrchestrationV2ThreadProjection["runs"];
}): OrchestrationV2ThreadProjection {
  return {
    thread: {
      id: ThreadId.make("thread-parent"),
      projectId: ProjectId.make("project-1"),
      title: "Main thread",
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: "lunacode",
      worktreePath: null,
      archivedAt: null,
      deletedAt: null,
    },
    runs: options.runs,
  } as unknown as OrchestrationV2ThreadProjection;
}

function makeTestLayer(input: {
  readonly parentProjection: OrchestrationV2ThreadProjection;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly isNonGit?: boolean;
  readonly onDispatch?: (command: unknown) => void;
  readonly onPrepareRun?: (args: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
  }) => void;
}) {
  const childThreadId = ThreadId.make("thread-child-1");
  const childRunId = RunId.make("run-child-1");
  const taskId = NodeId.make("task-1");

  return Layer.mergeAll(
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadProjection: () => Effect.succeed(input.parentProjection),
      hasReceipt: () => Effect.succeed(false),
      dispatch: (command) =>
        Effect.sync(() => {
          input.onDispatch?.(command);
          return {
            sequence: 42,
            storedEvents: [
              {
                event: {
                  type: "subagent.updated",
                  payload: {
                    id: taskId,
                    origin: "app_owned",
                    childThreadId,
                  },
                },
              },
              {
                event: {
                  type: "run.created",
                  threadId: childThreadId,
                  payload: {
                    id: childRunId,
                    ...(input.onPrepareRun ? { workspacePreparation: { kind: "worktree" } } : {}),
                  },
                },
              },
            ],
          } as never;
        }),
    }),
    Layer.mock(ThreadLaunchService.ThreadLaunchService)({
      isNonGitProject: () => Effect.succeed(input.isNonGit ?? false),
      checkWorktreeBase: () => Effect.void,
      prepareRun: (args) =>
        Effect.sync(() => {
          input.onPrepareRun?.(args);
        }),
    }),
    Layer.mock(ProviderRegistry.ProviderRegistry)({
      getProviders: Effect.succeed(input.providers),
    }),
    Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
    }),
    FileSystem.layerNoop({}),
    Layer.mock(ServerConfig.ServerConfig)({ attachmentsDir: "/tmp/t3-attachments" } as never),
    Layer.mock(DocumentText.DocumentText)({}),
  );
}

it("formats task prompts with optional role header", () => {
  expect(formatUserDelegatedTaskPrompt({ task: "  audit cache  ", role: "review" })).toBe(
    "[Role: review]\naudit cache",
  );
  expect(formatUserDelegatedTaskPrompt({ task: "  audit cache  ", role: "general" })).toBe(
    "audit cache",
  );
});

it.effect("rejects delegation when the thread has no started run yet", () =>
  delegateTaskFromUser({
    commandId: CommandId.make("cmd-no-run"),
    parentThreadId: ThreadId.make("thread-parent"),
    task: "Run targeted check",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "default-model",
    } as ModelSelection,
  }).pipe(
    Effect.flip,
    Effect.tap((error) =>
      Effect.sync(() => {
        expect(error.message).toContain("请先在当前会话发送首条消息后再委派子代理");
      }),
    ),
    Effect.provide(
      makeTestLayer({
        parentProjection: makeParentProjection({ runs: [] }),
        providers: [makeProvider("codex", "codex")],
      }),
    ),
  ),
);

it.effect("blocks delegation on exhausted cached provider quota without network probing", () =>
  delegateTaskFromUser({
    commandId: CommandId.make("cmd-exhausted"),
    parentThreadId: ThreadId.make("thread-parent"),
    task: "Inspect bug",
    modelSelection: {
      instanceId: ProviderInstanceId.make("claude-main"),
      model: "default-model",
    } as ModelSelection,
  }).pipe(
    Effect.flip,
    Effect.tap((error) =>
      Effect.sync(() => {
        expect(error.message).toContain("cached quota is exhausted");
        expect(error.message).toContain("codex");
      }),
    ),
    Effect.provide(
      makeTestLayer({
        parentProjection: makeParentProjection({
          runs: [
            { id: RunId.make("run-1"), status: "completed", rootNodeId: NodeId.make("root-1") },
          ] as never,
        }),
        providers: [
          makeProvider("claude-main", "claudeAgent", {
            checkedAt: NOW_ISO,
            windows: [
              {
                id: "session",
                kind: "session",
                label: "5-hour",
                usedPercent: 100,
                resetsAt: FUTURE_RESET,
              },
            ],
          }),
          makeProvider("codex", "codex", {
            checkedAt: NOW_ISO,
            windows: [{ id: "session", kind: "session", label: "5-hour", usedPercent: 25 }],
          }),
        ],
      }),
    ),
  ),
);

it.effect(
  "dispatches user delegation on settled parent runs with worktree prep when requested",
  () => {
    const dispatched: Array<Record<string, unknown>> = [];
    const prepared: Array<Record<string, unknown>> = [];
    return delegateTaskFromUser({
      commandId: CommandId.make("cmd-ok"),
      parentThreadId: ThreadId.make("thread-parent"),
      task: "Implement regression unit test",
      role: "test",
      isolation: "worktree",
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "default-model",
      } as ModelSelection,
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          expect(result.taskId).toBe(NodeId.make("task-1"));
          expect(result.childThreadId).toBe(ThreadId.make("thread-child-1"));
          expect(result.sequence).toBe(42);
          expect(dispatched).toHaveLength(1);
          expect(dispatched[0]?.type).toBe("delegated_task.request");
          expect(dispatched[0]?.createdBy).toBe("user");
          expect(dispatched[0]?.completionWake).toBe("always");
          expect(dispatched[0]?.task).toBe("[Role: test]\nImplement regression unit test");
          expect(dispatched[0]?.workspaceStrategy).toEqual({
            type: "worktree",
            baseRef: "lunacode",
            startFromOrigin: false,
          });
          expect(prepared).toHaveLength(1);
        }),
      ),
      Effect.provide(
        makeTestLayer({
          parentProjection: makeParentProjection({
            runs: [
              { id: RunId.make("run-1"), status: "completed", rootNodeId: NodeId.make("root-1") },
            ] as never,
          }),
          providers: [
            makeProvider("codex", "codex", {
              checkedAt: NOW_ISO,
              windows: [{ id: "session", kind: "session", label: "5-hour", usedPercent: 30 }],
            }),
          ],
          onDispatch: (command) => dispatched.push(command as Record<string, unknown>),
          onPrepareRun: (args) => prepared.push(args as unknown as Record<string, unknown>),
        }),
      ),
    );
  },
);

it.effect(
  "enforces approval-required + plan mode and read-only boundary when accessMode is read-only",
  () => {
    const dispatched: Array<Record<string, unknown>> = [];
    return delegateTaskFromUser({
      commandId: CommandId.make("cmd-readonly"),
      parentThreadId: ThreadId.make("thread-parent"),
      task: "Review auth handlers",
      role: "review",
      accessMode: "read-only",
      agentName: "代码审查员",
      agentPrompt: "仅汇报发现与行号。",
      isolation: "worktree",
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "default-model",
      } as ModelSelection,
    }).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          expect(dispatched).toHaveLength(1);
          expect(dispatched[0]?.runtimeMode).toBe("approval-required");
          expect(dispatched[0]?.interactionMode).toBe("plan");
          expect(dispatched[0]?.workspaceStrategy).toBeUndefined();
          expect(dispatched[0]?.title).toBe("代码审查员");
          expect(String(dispatched[0]?.task)).toContain("只读边界");
          expect(String(dispatched[0]?.task)).toContain("仅汇报发现与行号。");
          expect(String(dispatched[0]?.task)).toContain("Review auth handlers");
        }),
      ),
      Effect.provide(
        makeTestLayer({
          parentProjection: makeParentProjection({
            runs: [
              { id: RunId.make("run-1"), status: "completed", rootNodeId: NodeId.make("root-1") },
            ] as never,
          }),
          providers: [
            makeProvider("codex", "codex", {
              checkedAt: NOW_ISO,
              windows: [{ id: "session", kind: "session", label: "5-hour", usedPercent: 10 }],
            }),
          ],
          onDispatch: (command) => dispatched.push(command as Record<string, unknown>),
        }),
      ),
    );
  },
);
