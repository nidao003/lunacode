import type { LunaDiscussion, LunaDiscussionMember } from "@t3tools/contracts";
import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildRoundtablePrompt,
  extractReviewVerdict,
  isLunaDiscussionMemberThreadId,
  makeLunaDiscussionMemberThreadId,
  parseMentions,
  parseResearchAssignments,
  recommendDiscussionFormat,
  resolveNextStep,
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
});
