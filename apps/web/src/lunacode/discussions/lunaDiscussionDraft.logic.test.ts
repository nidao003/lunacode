import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { LUNA_DISCUSSION_PRESET_TEMPLATES } from "@t3tools/shared/lunaDiscussion";
import { describe, expect, it } from "vite-plus/test";

import { buildDelegationProviderCandidates } from "../lunaDelegationDialog.logic";
import {
  activeRequirementPresetKey,
  buildDefaultDraftMembers,
  buildNextAddedMember,
  disambiguateMemberLabel,
  summarizeDiscussionSettings,
} from "./lunaDiscussionDraft.logic";

function makeProvider(input: {
  readonly id: string;
  readonly driver: string;
  readonly displayName: string;
  readonly modelSlug: string;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.id),
    driver: ProviderDriverKind.make(input.driver),
    displayName: input.displayName,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-05T00:00:00.000Z",
    models: [
      {
        slug: input.modelSlug,
        name: input.modelSlug,
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  };
}

describe("lunaDiscussionDraft.logic", () => {
  it("falls back to generic perspective names when no providers are available", () => {
    const members = buildDefaultDraftMembers([]);
    expect(
      members.map((m) => ({ id: m.id, label: m.label, provider: m.providerInstanceId })),
    ).toEqual([
      { id: "member-1", label: "架构视角", provider: "" },
      { id: "member-2", label: "审查视角", provider: "" },
    ]);
  });

  it("seeds two members preferring distinct drivers and disambiguates duplicate names", () => {
    const claude = makeProvider({
      id: "claude-1",
      driver: "claudeAgent",
      displayName: "Claude Code",
      modelSlug: "claude-sonnet-4-5",
    });
    const codex = makeProvider({
      id: "codex-1",
      driver: "codex",
      displayName: "Codex",
      modelSlug: "gpt-5.3-codex",
    });
    const candidates = buildDelegationProviderCandidates([claude, codex], 1_000_000);
    const seeded = buildDefaultDraftMembers(candidates);
    expect(seeded).toHaveLength(2);
    expect(seeded[0]).toMatchObject({
      id: "member-1",
      label: "Claude Code",
      providerInstanceId: "claude-1",
      model: "claude-sonnet-4-5",
    });
    expect(seeded[1]).toMatchObject({
      id: "member-2",
      label: "Codex",
      providerInstanceId: "codex-1",
      model: "gpt-5.3-codex",
    });

    // Single provider seeds two instances with disambiguated second label
    const singleCandidates = buildDelegationProviderCandidates([claude], 1_000_000);
    const singleSeeded = buildDefaultDraftMembers(singleCandidates);
    expect(singleSeeded.map((m) => m.label)).toEqual(["Claude Code", "Claude Code 2"]);

    // Adding a third member rotates to unused provider first, then disambiguates
    const third = buildNextAddedMember(singleSeeded, candidates);
    expect(third.id).toBe("member-3");
    expect(third.providerInstanceId).toBe("codex-1");
    expect(third.label).toBe("Codex");

    expect(disambiguateMemberLabel("Codex", ["Claude Code", "Codex", "Codex 2"])).toBe("Codex 3");
  });

  it("classifies preset keys and formats collapsed settings summary cleanly", () => {
    expect(
      activeRequirementPresetKey({
        presets: ["concise"],
        custom: LUNA_DISCUSSION_PRESET_TEMPLATES.concise,
      }),
    ).toBe("concise");
    expect(activeRequirementPresetKey({ presets: [], custom: "" })).toBe("none");
    expect(activeRequirementPresetKey({ presets: ["concise"], custom: "" })).toBe("none");
    expect(activeRequirementPresetKey({ presets: ["concise"], custom: "自定义规则" })).toBe(
      "custom",
    );

    expect(
      summarizeDiscussionSettings(3, {
        presets: ["concise"],
        custom: LUNA_DISCUSSION_PRESET_TEMPLATES.concise,
      }),
    ).toBe("最多 3 轮 · 简洁讨论");
    expect(
      summarizeDiscussionSettings(4, {
        presets: [],
        custom: "",
        anonymousPeerReview: true,
      }),
    ).toBe("最多 4 轮 · 无额外要求 · 匿名互评");
    expect(
      summarizeDiscussionSettings(2, {
        presets: [],
        custom: "聚焦并发竞争问题",
        anonymousPeerReview: true,
      }),
    ).toBe("最多 2 轮 · 自定义要求 · 匿名互评");
  });
});
