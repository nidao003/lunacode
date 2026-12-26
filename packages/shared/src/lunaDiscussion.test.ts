import type { LunaDiscussion, LunaDiscussionMember } from "@t3tools/contracts/lunaDiscussions";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  LUNA_DISCUSSION_PRESET_TEMPLATES,
  buildConclusionPrompt,
  buildMemberAliasMap,
  buildResearchPlanPrompt,
  buildRoundtablePrompt,
  estimateDiscussionTurns,
  extractReviewVerdict,
  isLunaDiscussionMemberThreadId,
  makeLunaDiscussionMemberThreadId,
  parseMentions,
  parseResearchAssignments,
  recommendDiscussionFormat,
  resolveHostMember,
  resolveNextStep,
  selectDeltaTurnsForMember,
} from "./lunaDiscussion.ts";

describe("lunaDiscussion shared helpers", () => {
  it("creates and detects hidden discussion member thread ids", () => {
    const threadId = makeLunaDiscussionMemberThreadId("disc-1", "mem-a");
    expect(threadId).toBe("luna-disc:disc-1:mem-a");
    expect(isLunaDiscussionMemberThreadId(threadId)).toBe(true);
    expect(isLunaDiscussionMemberThreadId("thread:normal-1")).toBe(false);
  });

  it("recommends review, research, or roundtable deterministically without LLM calls", () => {
    expect(recommendDiscussionFormat("请帮我做一次 PR diff 的代码审查和安全审计")).toBe("review");
    expect(recommendDiscussionFormat("调研并对比 Zustand 与 Jotai 的技术选型方案")).toBe(
      "research",
    );
    expect(recommendDiscussionFormat("讨论下个季度我们如何优化用户引导流程")).toBe("roundtable");
  });

  it("parses @mentions accurately preferring longer labels", () => {
    const members: ReadonlyArray<Pick<LunaDiscussionMember, "id" | "label">> = [
      { id: "m1", label: "架构师" },
      { id: "m2", label: "架构师助手" },
      { id: "m3", label: "QA" },
    ];
    expect(parseMentions("请问 @架构师助手 和 @QA 怎么看？", members)).toEqual(["m2", "m3"]);
    expect(parseMentions("没有艾特任何人", members)).toEqual([]);
  });

  it("injects debateStances into member prompt and parses research assignments", () => {
    const discussion: LunaDiscussion = {
      id: "disc-1" as LunaDiscussion["id"],
      title: "是否重构状态层",
      topic: "讨论是否用 Effect Atom 替换现有局部状态",
      format: "roundtable",
      status: "active",
      phase: "discussing",
      round: 1,
      maxRounds: 3,
      requirements: {
        presets: ["debate", "concise"],
        debateStances: {
          m1: "支持立即全量替换",
          m2: "反对全量替换，主张渐进迁移",
        },
        custom: "附带迁移工作量评估",
      },
      members: [
        {
          id: "m1",
          label: "激进派",
          threadId: ThreadId.make("luna-disc:disc-1:m1"),
          status: "idle",
        },
        {
          id: "m2",
          label: "稳健派",
          threadId: ThreadId.make("luna-disc:disc-1:m2"),
          status: "idle",
        },
      ],
      turns: [],
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
    };

    const prompt = buildRoundtablePrompt({
      discussion,
      member: discussion.members[0]!,
      isFirstTurnForMember: true,
    });
    expect(prompt).toContain("支持立即全量替换");
    expect(prompt).toContain("附带迁移工作量评估");

    const assignments = parseResearchAssignments(
      "- [激进派]: 统计迁移后的代码行数降幅\n- [稳健派]: 评估测试改造工时",
      discussion.members,
      discussion.topic,
    );
    expect(assignments.get("m1")).toBe("统计迁移后的代码行数降幅");
    expect(assignments.get("m2")).toBe("评估测试改造工时");
    expect(extractReviewVerdict("VERDICT: NEEDS_CHANGES\n细节待改")).toBe("NEEDS_CHANGES");
  });

  it("resolves step progression across all 3 formats", () => {
    expect(
      resolveNextStep({ format: "roundtable", phase: "discussing", round: 1, maxRounds: 3 }),
    ).toEqual({
      action: "next_round",
      nextPhase: "discussing",
      round: 2,
    });
    expect(
      resolveNextStep({ format: "roundtable", phase: "discussing", round: 3, maxRounds: 3 }),
    ).toEqual({
      action: "conclude",
      nextPhase: "concluding",
    });
    expect(
      resolveNextStep({ format: "review", phase: "review_inspecting", round: 1, maxRounds: 3 }),
    ).toEqual({
      action: "next_round",
      nextPhase: "review_round",
      round: 2,
    });
    expect(
      resolveNextStep({ format: "research", phase: "research_planning", round: 1, maxRounds: 3 }),
    ).toEqual({
      action: "next_round",
      nextPhase: "research_investigating",
      round: 2,
    });
  });

  it("injects inline member.stance without requiring the debate preset", () => {
    const discussion: LunaDiscussion = {
      id: "disc-stance" as LunaDiscussion["id"],
      title: "是否拆分状态层",
      topic: "讨论状态层重构边界",
      format: "roundtable",
      status: "active",
      phase: "discussing",
      round: 1,
      maxRounds: 3,
      requirements: {
        presets: ["concise"],
        custom: LUNA_DISCUSSION_PRESET_TEMPLATES.concise,
      },
      members: [
        {
          id: "m1",
          label: "Claude Code",
          stance: "支持拆分两层",
          threadId: ThreadId.make("luna-disc:disc-stance:m1"),
          status: "idle",
        },
        {
          id: "m2",
          label: "Codex",
          threadId: ThreadId.make("luna-disc:disc-stance:m2"),
          status: "idle",
        },
      ],
      turns: [],
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
    };

    const prompt = buildRoundtablePrompt({
      discussion,
      member: discussion.members[0]!,
      isFirstTurnForMember: true,
    });
    expect(prompt).toContain("支持拆分两层");
    expect(prompt).toContain("每次发言尽量控制在 600 字以内");

    // Explicitly cleared custom: "" suppresses requirements bullets unless stance exists
    const clearedDisc: LunaDiscussion = {
      ...discussion,
      requirements: { presets: ["concise"], custom: "" },
    };
    const promptForM2 = buildRoundtablePrompt({
      discussion: clearedDisc,
      member: clearedDisc.members[1]!,
      isFirstTurnForMember: true,
    });
    expect(promptForM2).not.toContain("## 讨论风格与约束");
    expect(promptForM2).not.toContain("每次发言尽量控制在 600 字以内");
  });

  it("anonymizes peer labels in roster/transcript and parses alias assignments under anonymousPeerReview", () => {
    const discussion: LunaDiscussion = {
      id: "disc-anon" as LunaDiscussion["id"],
      title: "匿名评估",
      topic: "调研缓存一致性方案",
      format: "research",
      status: "active",
      phase: "research_investigating",
      round: 1,
      maxRounds: 3,
      hostMemberId: "m2",
      requirements: {
        presets: [],
        custom: "",
        anonymousPeerReview: true,
      },
      members: [
        {
          id: "m1",
          label: "Claude Code",
          threadId: ThreadId.make("luna-disc:disc-anon:m1"),
          status: "idle",
        },
        {
          id: "m2",
          label: "Codex",
          threadId: ThreadId.make("luna-disc:disc-anon:m2"),
          status: "idle",
        },
      ],
      turns: [
        {
          id: "t1",
          round: 1,
          phase: "discussing",
          memberId: "m1",
          memberLabel: "Claude Code",
          role: "member",
          content: "我建议先统一写入锁。",
          createdAt: "2026-12-04T00:01:00.000Z",
        },
        {
          id: "t2",
          round: 1,
          phase: "discussing",
          memberLabel: "发起人",
          role: "user",
          content: "请补充容错对比",
          createdAt: "2026-12-04T00:01:10.000Z",
        },
      ],
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:01:10.000Z",
    };

    const m2Prompt = buildRoundtablePrompt({
      discussion,
      member: discussion.members[1]!,
      isFirstTurnForMember: true,
    });
    expect(m2Prompt).toContain("成员 B（Codex）");
    expect(m2Prompt).toContain("同组参与成员：成员 A、成员 B");
    expect(m2Prompt).toContain("[第 1 轮 · 成员 A]");
    expect(m2Prompt).toContain("[第 1 轮 · 发起人（发起人插话）]");
    expect(m2Prompt).not.toContain("Claude Code");

    const planPrompt = buildResearchPlanPrompt({
      discussion,
      leadMember: discussion.members[1]!,
      investigators: [discussion.members[0]!],
      isFirstTurnForMember: false,
    });
    expect(planPrompt).toContain("- 成员 A");
    expect(planPrompt).not.toContain("Claude Code");

    const aliasMap = buildMemberAliasMap(discussion.members);
    const assignments = parseResearchAssignments(
      "- [成员 A]: 检查文件原子重命名在 Windows 上的限制",
      [discussion.members[0]!],
      discussion.topic,
      aliasMap,
    );
    expect(assignments.get("m1")).toBe("检查文件原子重命名在 Windows 上的限制");

    const conclusionPrompt = buildConclusionPrompt({
      discussion: { ...discussion, format: "roundtable" },
      synthesizer: discussion.members[1]!,
      isFirstTurnForMember: false,
    });
    expect(conclusionPrompt).toContain("[第 1 轮 · 成员 A]");
    expect(conclusionPrompt).not.toContain("Claude Code");
  });

  it("resolves hostMemberId with safe fallback and estimates turns across formats", () => {
    const members: Array<LunaDiscussionMember> = [
      { id: "m1", label: "甲", threadId: ThreadId.make("luna-disc:x:m1"), status: "idle" },
      { id: "m2", label: "乙", threadId: ThreadId.make("luna-disc:x:m2"), status: "idle" },
    ];
    expect(resolveHostMember({ members, hostMemberId: "m2" })?.id).toBe("m2");
    expect(resolveHostMember({ members, hostMemberId: "missing" })?.id).toBe("m1");
    expect(resolveHostMember({ members })?.id).toBe("m1");

    expect(
      estimateDiscussionTurns({ format: "auto", topic: "", memberCount: 2, maxRounds: 3 }),
    ).toEqual({
      resolvedFormat: "roundtable",
      minTurns: 3,
      maxTurns: 7,
      flowText: "独立作答 → 互相回应 → 主持人总结",
      summaryText: "最多 3-7 次发言",
    });

    expect(
      estimateDiscussionTurns({
        format: "auto",
        topic: "请对 PR diff 做代码审查",
        memberCount: 3,
        maxRounds: 2,
      }),
    ).toEqual({
      resolvedFormat: "review",
      minTurns: 4,
      maxTurns: 7,
      flowText: "独立巡检 → 交叉复核 → 主持人裁决",
      summaryText: "最多 7 次发言",
    });

    expect(
      estimateDiscussionTurns({
        format: "research",
        topic: "调研缓存层",
        memberCount: 3,
        maxRounds: 4,
      }),
    ).toEqual({
      resolvedFormat: "research",
      minTurns: 4,
      maxTurns: 4,
      flowText: "主持人拆解 → 并行调研 → 主持人汇总",
      summaryText: "最多 4 次发言",
    });
  });

  it("slices delta turns after lastSeenTurnId, excludes self replies, and deduplicates userInterjection", () => {
    const turns: LunaDiscussion["turns"] = [
      {
        id: "t1",
        round: 1,
        phase: "discussing",
        memberId: "m1",
        memberLabel: "甲",
        role: "member",
        content: "甲第1轮",
        createdAt: "2026-12-15T00:00:01.000Z",
      },
      {
        id: "t2",
        round: 1,
        phase: "discussing",
        memberId: "m2",
        memberLabel: "乙",
        role: "member",
        content: "乙第1轮",
        createdAt: "2026-12-15T00:00:02.000Z",
      },
      {
        id: "t3",
        round: 2,
        phase: "discussing",
        memberId: "m1",
        memberLabel: "甲",
        role: "member",
        content: "甲第2轮",
        createdAt: "2026-12-15T00:00:03.000Z",
      },
      {
        id: "t4",
        round: 2,
        phase: "discussing",
        memberLabel: "发起人",
        role: "user",
        content: "请补充容错方案",
        createdAt: "2026-12-15T00:00:04.000Z",
      },
    ];

    expect(
      selectDeltaTurnsForMember({
        turns,
        lastSeenTurnId: "t2",
        currentMemberId: "m1",
        fallbackLimit: 16,
      }).map((t) => t.id),
    ).toEqual(["t4"]);

    const discussion: LunaDiscussion = {
      id: "disc-delta" as LunaDiscussion["id"],
      title: "Delta",
      topic: "Delta 切片",
      format: "roundtable",
      status: "active",
      phase: "discussing",
      round: 2,
      maxRounds: 3,
      requirements: { presets: [], custom: "" },
      members: [
        {
          id: "m1",
          label: "甲",
          threadId: ThreadId.make("luna-disc:delta:m1"),
          status: "idle",
          lastSeenTurnId: "t2",
        },
        {
          id: "m2",
          label: "乙",
          threadId: ThreadId.make("luna-disc:delta:m2"),
          status: "idle",
          lastSeenTurnId: "t4",
        },
      ],
      turns,
      createdAt: "2026-12-15T00:00:00.000Z",
      updatedAt: "2026-12-15T00:00:04.000Z",
    };

    const m1Prompt = buildRoundtablePrompt({
      discussion,
      member: discussion.members[0]!,
      isFirstTurnForMember: false,
      userInterjection: "请补充容错方案",
    });
    expect(m1Prompt).not.toContain("甲第1轮");
    expect(m1Prompt).not.toContain("乙第1轮");
    expect(m1Prompt).not.toContain("甲第2轮");
    expect(m1Prompt.split("请补充容错方案")).toHaveLength(2);
    expect(m1Prompt).not.toContain("## 发起人刚补充的指令/提问");

    const m2Prompt = buildRoundtablePrompt({
      discussion,
      member: discussion.members[1]!,
      isFirstTurnForMember: false,
    });
    expect(m2Prompt).not.toContain("## 自你上次发言以来的新增讨论");
  });

  it("checks userInterjection dedup only against turnsShown after fallbackLimit truncation", () => {
    const excessTurns: LunaDiscussion["turns"] = [
      {
        id: "t-old-user",
        round: 1,
        phase: "discussing",
        memberLabel: "发起人",
        role: "user",
        content: "重点核对重试上限",
        createdAt: "2026-12-15T00:00:00.000Z",
      },
      ...Array.from({ length: 18 }, (_, index) => ({
        id: `t-peer-${index + 1}`,
        round: 1,
        phase: "discussing" as const,
        memberId: "m2",
        memberLabel: "乙",
        role: "member" as const,
        content: `补充发言 ${index + 1}`,
        createdAt: `2026-12-15T00:01:${String(index).padStart(2, "0")}.000Z`,
      })),
    ];

    const discussion: LunaDiscussion = {
      id: "disc-delta-trunc" as LunaDiscussion["id"],
      title: "Delta Truncation",
      topic: "Delta 截断去重",
      format: "roundtable",
      status: "active",
      phase: "discussing",
      round: 2,
      maxRounds: 3,
      requirements: { presets: [], custom: "" },
      members: [
        {
          id: "m1",
          label: "甲",
          threadId: ThreadId.make("luna-disc:delta-trunc:m1"),
          status: "idle",
        },
        {
          id: "m2",
          label: "乙",
          threadId: ThreadId.make("luna-disc:delta-trunc:m2"),
          status: "idle",
        },
      ],
      turns: excessTurns,
      createdAt: "2026-12-15T00:00:00.000Z",
      updatedAt: "2026-12-15T00:01:20.000Z",
    };

    const prompt = buildRoundtablePrompt({
      discussion,
      member: discussion.members[0]!,
      isFirstTurnForMember: false,
      userInterjection: "重点核对重试上限",
    });
    expect(prompt).not.toContain("t-old-user");
    expect(prompt).not.toContain("补充发言 1\n");
    expect(prompt).toContain("## 发起人刚补充的指令/提问\n重点核对重试上限");
  });
});
