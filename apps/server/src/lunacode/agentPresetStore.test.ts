import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { compileSquadToFlowSpec } from "@t3tools/shared/lunaSquadCompiler";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import { validateFlowSpec } from "../workflows/flow/FlowValidator.ts";
import { makeLunaAgentStore } from "./agentPresetStore.ts";

it.effect("returns empty agent and squad lists when folders do not exist yet", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-agent-store-empty-" });
      const store = yield* makeLunaAgentStore.pipe(
        Effect.provide(ServerConfig.layerTest(dir, { prefix: "luna-agent-store-empty-" })),
      );
      const agentsResult = yield* store.listAgents;
      const squadsResult = yield* store.listSquads;

      expect(agentsResult.agents).toEqual([]);
      expect(squadsResult.squads).toEqual([]);
      expect(yield* fs.exists(store.agentsDir)).toBe(false);
      expect(yield* fs.exists(store.squadsDir)).toBe(false);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("saves, lists, reads, deletes markdown agents and rejects invalid ids", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-agent-store-crud-" });
      const store = yield* makeLunaAgentStore.pipe(
        Effect.provide(ServerConfig.layerTest(dir, { prefix: "luna-agent-store-crud-" })),
      );
      const saved = yield* store.saveAgent({
        id: "code-reviewer",
        name: "代码审查员",
        description: "只读审查",
        accessMode: "read-only",
        delegationRole: "review",
        providerInstanceId: "claude-main",
        model: "claude-sonnet-4-5",
        isolation: "shared",
        tags: ["只读", "审查"],
        prompt: "严格只读审查变更风险。",
      });
      expect(saved.agent.id).toBe("code-reviewer");
      expect(saved.agent.filePath?.endsWith("code-reviewer.md")).toBe(true);

      const listed = yield* store.listAgents;
      expect(listed.agents).toHaveLength(1);
      expect(listed.agents[0]?.name).toBe("代码审查员");
      expect(listed.agents[0]?.accessMode).toBe("read-only");

      const fetched = yield* store.getAgent("code-reviewer");
      expect(fetched?.prompt).toBe("严格只读审查变更风险。");

      const traversalError = yield* store.getAgent("../etc/passwd").pipe(Effect.flip);
      expect(traversalError.message).toContain("ID");

      const deleted = yield* store.deleteAgent("code-reviewer");
      expect(deleted.deleted).toBe(true);
      expect((yield* store.listAgents).agents).toHaveLength(0);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("saves squads and compiles valid FlowSpec accepted by FlowValidator without errors", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-squad-store-" });
      const store = yield* makeLunaAgentStore.pipe(
        Effect.provide(ServerConfig.layerTest(dir, { prefix: "luna-squad-store-" })),
      );
      const saved = yield* store.saveSquad({
        id: "review-and-fix",
        name: "双审与隔离修复小队",
        description: "两位只读并行调研，一位在 Worktree 中修复",
        captainProviderInstanceId: "claude-main",
        captainModel: "claude-opus-4-5",
        captainInstructions: "汇总双审结论再转入修复。",
        members: [
          {
            id: "explore",
            label: "结构调研",
            accessMode: "read-only",
            delegationRole: "research",
            instructions: "理清模块依赖",
          },
          {
            id: "review",
            label: "风控审查",
            accessMode: "read-only",
            delegationRole: "review",
            instructions: "列出潜在并发与空值问题",
          },
          {
            id: "fix",
            label: "隔离修复",
            accessMode: "develop",
            delegationRole: "implementation",
            isolation: "worktree",
            instructions: "落地修复并运行测试",
          },
        ],
      });
      expect(saved.squad.id).toBe("review-and-fix");

      const flowSpec = compileSquadToFlowSpec({
        squad: saved.squad,
        agentsById: new Map(),
        projectPath: dir,
      });
      const validation = validateFlowSpec(flowSpec);
      expect(validation.valid).toBe(true);
      expect(validation.issues.filter((i) => i.severity === "error")).toEqual([]);
      expect(validation.parallelWriteRisks).toEqual([]);

      const listed = yield* store.listSquads;
      expect(listed.squads).toHaveLength(1);
      const removed = yield* store.deleteSquad("review-and-fix");
      expect(removed.deleted).toBe(true);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
