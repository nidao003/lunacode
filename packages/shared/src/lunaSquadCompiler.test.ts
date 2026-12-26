import type { LunaAgentPreset, LunaSquad } from "@t3tools/contracts/lunaAgents";
import { FlowSpec } from "@t3tools/contracts/workflowFlow";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  buildSquadCaptainPrompt,
  compileSquadToFlowSpec,
  summarizeSquadTopology,
} from "./lunaSquadCompiler.ts";

const decodeFlowSpec = Schema.decodeSync(FlowSpec);

const AGENTS = new Map<string, LunaAgentPreset>([
  [
    "explorer",
    {
      id: "explorer",
      name: "代码探索员",
      description: "只读探索",
      accessMode: "read-only",
      delegationRole: "research",
      providerInstanceId: "claude-main",
      model: "claude-sonnet-4-5",
      isolation: "shared",
      prompt: "先定位文件与符号引用链。",
      updatedAt: "2026-12-04T00:00:00.000Z",
    },
  ],
]);

const SQUAD: LunaSquad = {
  id: "bugfix-squad",
  name: "排障修复小队",
  description: "只读分诊 + 隔离修复 + 测试验证",
  captainAgentPresetId: "explorer",
  captainProviderInstanceId: "claude-main",
  captainModel: "claude-opus-4-5",
  captainInstructions: "汇总所有成员发现后给出最终报告。",
  members: [
    {
      id: "scout",
      label: "代码分诊",
      agentPresetId: "explorer",
      accessMode: "read-only",
      delegationRole: "research",
      instructions: "定位故障模块",
    },
    {
      id: "reviewer",
      label: "安全审查",
      accessMode: "read-only",
      delegationRole: "review",
      providerInstanceId: "antigravity",
      model: "gemini-pro",
      isolation: "shared",
      instructions: "检查权限边界",
    },
    {
      id: "fixer",
      label: "补丁实现",
      accessMode: "develop",
      delegationRole: "implementation",
      providerInstanceId: "codex",
      model: "gpt-5.4",
      isolation: "worktree",
      instructions: "提交最小修复并跑单测",
    },
  ],
  updatedAt: "2026-12-04T00:00:00.000Z",
};

describe("lunaSquadCompiler", () => {
  it("summarizes read-only and develop member counts cleanly", () => {
    expect(summarizeSquadTopology(SQUAD)).toEqual({
      totalMembers: 3,
      readOnlyCount: 2,
      developCount: 1,
      summary: "1 位只读队长 → 2 位只读成员并行调研 → 1 位开发成员串行/隔离执行",
    });
  });

  it("builds structured read-only captain prompt referencing native delegate_task", () => {
    const prompt = buildSquadCaptainPrompt({
      squad: SQUAD,
      agentsById: AGENTS,
      userGoal: "排查登录偶发 500 错误",
      projectName: "lunacode",
    });
    expect(prompt).toContain("只读队长");
    expect(prompt).toContain("orchestrator_capabilities");
    expect(prompt).toContain("delegate_task");
    expect(prompt).toContain("代码分诊");
    expect(prompt).toContain("安全审查");
    expect(prompt).toContain("补丁实现");
    expect(prompt).toContain("antigravity / gemini-pro");
    expect(prompt).toContain("codex / gpt-5.4");
    expect(prompt).toContain("排查登录偶发 500 错误");
  });

  it("includes plan-first guidance and previous redo attempts when requested", () => {
    const prompt = buildSquadCaptainPrompt({
      squad: { ...SQUAD, captainLabel: "首席队长", captainRoleSummary: "聚焦整体把关。" },
      agentsById: AGENTS,
      userGoal: "优化缓存失效策略",
      planFirst: true,
      previousAttempts: [{ attemptNumber: 1, reason: "缺少并发冲突测试" }],
    });
    expect(prompt).toContain("首席队长");
    expect(prompt).toContain("先与用户对齐规划");
    expect(prompt).toContain("第 1 次尝试：缺少并发冲突测试");
  });

  it("compiles a valid FlowSpec v1 with read-only fan-out and serial worktree develop nodes", () => {
    const spec = compileSquadToFlowSpec({
      squad: SQUAD,
      agentsById: AGENTS,
      projectPath: "/repo/t3code",
    });
    const decoded = decodeFlowSpec(spec);
    expect(decoded.name).toBe("bugfix-squad");
    expect(decoded.bots.captain?.interactionMode).toBe("plan");
    expect(decoded.bots.captain?.runtimeMode).toBe("approval-required");

    const stepNodes = decoded.nodes.filter((n) => n.kind === "agent");
    expect(stepNodes).toHaveLength(4);

    const edgesFromCaptain = decoded.edges.filter((e) => e.from === "plan_captain");
    expect(edgesFromCaptain).toHaveLength(2);

    const devBot = Object.values(decoded.bots).find((b) => b.label === "补丁实现");
    expect(devBot?.workspace).toBe("worktree");
    expect(devBot?.interactionMode).toBe("default");
  });
});
