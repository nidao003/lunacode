import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { Project } from "@t3tools/contracts/project";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeLunaAgentStore } from "./agentPresetStore.ts";
import { makeLunaTaskService, type LunaTaskLaunchRuntime } from "./taskStore.ts";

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
    models: [{ slug: "claude-sonnet-4-5", name: "Sonnet", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
    ...(usageLimits ? { usageLimits } : {}),
  };
}

it.effect("returns empty list without creating tasks folder yet", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-task-empty-" });
      const store = yield* makeLunaTaskService().pipe(
        Effect.provide(ServerConfig.layerTest(dir, { prefix: "luna-task-empty-" })),
      );
      const result = yield* store.list;
      expect(result.tasks).toEqual([]);
      expect(yield* fs.exists(store.tasksDir)).toBe(false);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("supports task CRUD, dependency cycle checks, redo attempts, and delete pruning", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-task-crud-" });
      const launchedCalls: Array<{ title: string; planOnly: boolean; executorKind: string }> = [];
      const interruptedThreads: Array<string> = [];

      const runtime: LunaTaskLaunchRuntime = {
        launchTask: (input) =>
          Effect.sync(() => {
            launchedCalls.push({
              title: input.task.title,
              planOnly: input.planOnly,
              executorKind: input.executor.kind,
            });
            return { threadId: ThreadId.make(`thread-${launchedCalls.length}`) };
          }),
        interruptTaskThread: (input) =>
          Effect.sync(() => {
            interruptedThreads.push(input.threadId);
          }),
      };

      const projectId = ProjectId.make("project-1");
      const { store, agentStore } = yield* Effect.gen(function* () {
        const agentStore = yield* makeLunaAgentStore;
        const store = yield* makeLunaTaskService({ agentStore, runtime });
        return { store, agentStore };
      }).pipe(Effect.provide(ServerConfig.layerTest(dir, { prefix: "luna-task-crud-" })));

      yield* agentStore.saveSquad({
        id: "squad-alpha",
        name: "Alpha 小队",
        description: "测试小队",
        captainInstructions: "统筹规划",
        members: [
          {
            id: "dev-1",
            label: "开发",
            accessMode: "develop",
            delegationRole: "implementation",
            instructions: "实现需求",
          },
        ],
      });

      const first = (yield* store.create({
        title: "先完成基础模块",
        details: "准备数据库脚本",
        projectId,
      })).task;
      expect(first.shortId).toHaveLength(6);
      expect(first.status).toBe("pending");

      const second = (yield* store.create({
        title: "接入看板 UI",
        projectId,
        dependsOn: [first.id],
        executor: { kind: "squad", squadId: "squad-alpha" },
      })).task;

      // Cycle detection when adding `second` as dependency of `first`
      const cycleErr = yield* store
        .update({ id: first.id, dependsOn: [second.id] })
        .pipe(Effect.flip);
      expect(cycleErr.message).toContain("循环依赖");

      // Self-dependency error
      const selfErr = yield* store
        .update({ id: first.id, dependsOn: [first.id] })
        .pipe(Effect.flip);
      expect(selfErr.message).toContain("依赖自己");

      // Starting `second` while `first` is pending forces planOnly: true
      const startedSecond = yield* store.start({ id: second.id });
      expect(startedSecond.task.status).toBe("running");
      expect(startedSecond.threadId).toBe("thread-1");
      expect(launchedCalls[0]).toEqual({
        title: "接入看板 UI",
        planOnly: true,
        executorKind: "squad",
      });

      // Switching squad while running must fail
      const squadSwitchErr = yield* store
        .update({ id: second.id, executor: { kind: "unassigned" } })
        .pipe(Effect.flip);
      expect(squadSwitchErr.message).toContain("不可切换执行团队");

      // Redo interrupts running thread and records attempt #1
      const redone = (yield* store.transition({
        id: second.id,
        action: "redo",
        reason: "需要重新设计接口",
      })).task;
      expect(interruptedThreads).toEqual(["thread-1"]);
      expect(redone.status).toBe("pending");
      expect(redone.threadId).toBeUndefined();
      expect(redone.attempts).toHaveLength(1);
      expect(redone.attempts[0]).toMatchObject({
        attemptNumber: 1,
        reason: "需要重新设计接口",
        threadId: "thread-1",
      });

      // Complete `first`, now starting `second` allows execute (`planOnly: false`)
      yield* store.transition({ id: first.id, action: "mark_done" });
      yield* store.start({ id: second.id });
      expect(launchedCalls[1]).toEqual({
        title: "接入看板 UI",
        planOnly: false,
        executorKind: "squad",
      });

      // Submit -> Accept -> Done
      const submitted = (yield* store.transition({ id: second.id, action: "submit" })).task;
      expect(submitted.status).toBe("review");
      const accepted = (yield* store.transition({ id: second.id, action: "accept" })).task;
      expect(accepted.status).toBe("done");

      // Deleting `first` prunes it from `second.dependsOn`
      const deleted = yield* store.delete(first.id);
      expect(deleted.deleted).toBe(true);
      const afterDelete = (yield* store.list).tasks;
      expect(afterDelete).toHaveLength(1);
      expect(afterDelete[0]?.dependsOn).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("enforces cached quota check and launches read-only captain via default runtime", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-task-runtime-" });
      const projectId = ProjectId.make("project-rt");
      const launchInputs: Array<Record<string, unknown>> = [];

      const exhaustedProvider = makeProvider("claude-exhausted", "claudeAgent", {
        checkedAt: "2026-12-04T11:55:00.000Z",
        zeroSpendCap: true,
        windows: [],
      });
      const healthyProvider = makeProvider("claude-ok", "claudeAgent", {
        checkedAt: "2026-12-04T11:55:00.000Z",
        windows: [{ id: "5h", kind: "session", label: "5-hour", usedPercent: 20 }],
      });

      const project: Project = {
        id: projectId,
        title: "Luna Demo",
        workspaceRoot: dir,
        repositoryIdentity: null,
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("claude-ok"),
          model: "claude-sonnet-4-5",
        },
        scripts: [],
        createdAt: "2026-12-04T10:00:00.000Z",
        updatedAt: "2026-12-04T10:00:00.000Z",
        deletedAt: null,
      };

      const testLayer = Layer.mergeAll(
        ServerConfig.layerTest(dir, { prefix: "luna-task-runtime-" }),
        ServerSettings.ServerSettingsService.layerTest(),
        Layer.succeed(ProviderRegistry.ProviderRegistry, {
          getProviders: Effect.succeed([exhaustedProvider, healthyProvider]),
        } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
        Layer.succeed(ProjectService.ProjectService, {
          getById: (id: ProjectId) =>
            Effect.succeed(id === projectId ? Option.some(project) : Option.none()),
        } as unknown as ProjectService.ProjectService["Service"]),
        Layer.succeed(ThreadLaunch.ThreadLaunchService, {
          launch: (input: Record<string, unknown>) =>
            Effect.sync(() => {
              launchInputs.push(input);
              return { threadId: ThreadId.make("thread-launched-1") };
            }),
        } as unknown as ThreadLaunch.ThreadLaunchService["Service"]),
        Layer.succeed(ThreadManagement.ThreadManagementService, {
          interruptThread: () => Effect.succeed({ type: "interrupt_requested" as const }),
        } as unknown as ThreadManagement.ThreadManagementService["Service"]),
      );

      const { store } = yield* Effect.gen(function* () {
        const agentStore = yield* makeLunaAgentStore;
        const store = yield* makeLunaTaskService({ agentStore });
        return { store };
      }).pipe(Effect.provide(testLayer));

      const blockedTask = (yield* store.create({
        title: "用耗尽实例执行",
        projectId,
        executor: {
          kind: "agent",
          providerInstanceId: "claude-exhausted",
          model: "claude-sonnet-4-5",
        },
      })).task;

      const quotaErr = yield* store.start({ id: blockedTask.id }).pipe(Effect.flip);
      expect(quotaErr.message).toContain("exhausted");
      expect(quotaErr.message).toContain("claude-ok");
      expect(launchInputs).toHaveLength(0);

      const validTask = (yield* store.create({
        title: "用健康实例规划执行",
        details: "梳理模块入口",
        projectId,
        launchMode: "plan",
        workspaceMode: "worktree",
        executor: {
          kind: "agent",
          providerInstanceId: "claude-ok",
          model: "claude-sonnet-4-5",
        },
      })).task;

      const launched = yield* store.start({ id: validTask.id });
      expect(launched.threadId).toBe("thread-launched-1");
      expect(launchInputs).toHaveLength(1);
      expect(launchInputs[0]?.interactionMode).toBe("plan");
      expect(launchInputs[0]?.runtimeMode).toBe("approval-required");
      expect(launchInputs[0]?.workspaceStrategy).toEqual({ type: "root" });
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
