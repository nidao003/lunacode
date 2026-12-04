import { describe, expect, it } from "vite-plus/test";
import {
  createDefaultSquadSeed,
  createSquadCopySeed,
  LUNA_SQUAD_TEMPLATES,
  promoteMemberToCaptain,
  validateSquadDraft,
} from "./lunaSquadTemplates.ts";

describe("lunaSquadTemplates", () => {
  it("pre-fills Captain / Dev / Review and pairs distinct secondary provider when available", () => {
    const seed = createDefaultSquadSeed({
      providers: [
        { instanceId: "claude-main", driverKind: "claude", defaultModelSlug: "claude-opus-4-5" },
        { instanceId: "codex-alt", driverKind: "codex", defaultModelSlug: "gpt-5.4" },
      ],
    });
    expect(seed.captainLabel).toBe("队长");
    expect(seed.captainProviderInstanceId).toBe("claude-main");
    expect(seed.members).toHaveLength(2);
    expect(seed.members[0]).toMatchObject({
      label: "开发",
      accessMode: "develop",
      providerInstanceId: "claude-main",
    });
    expect(seed.members[1]).toMatchObject({
      label: "审查",
      accessMode: "read-only",
      providerInstanceId: "codex-alt",
    });
  });

  it("promotes a develop member to read-only captain while demoting former captain to read-only member", () => {
    const seed = createDefaultSquadSeed({
      providers: [
        { instanceId: "claude-main", driverKind: "claude", defaultModelSlug: "claude-opus-4-5" },
        { instanceId: "codex-alt", driverKind: "codex", defaultModelSlug: "gpt-5.4" },
      ],
    });
    const promoted = promoteMemberToCaptain({ ...seed, name: "网站团队" as typeof seed.name }, 0);
    expect(promoted.captainLabel).toBe("开发");
    expect(promoted.captainProviderInstanceId).toBe("claude-main");
    expect(promoted.members[0]?.label).toBe("队长");
    expect(promoted.members[0]?.accessMode).toBe("read-only");
    // Member index 1 is still read-only, so validation warns at least one develop member is required.
    expect(validateSquadDraft(promoted)).toContain("开发/测试");
  });

  it("validates duplicate names and creates clean copy seeds", () => {
    const template = LUNA_SQUAD_TEMPLATES[0]!;
    const valid = template.buildSeed([
      { instanceId: "codex-1", driverKind: "codex", defaultModelSlug: "gpt-5.4" },
    ]);
    expect(validateSquadDraft(valid)).toBeNull();

    const duplicateName = {
      ...valid,
      members: valid.members.map((m, i) =>
        i === 1 ? { ...m, label: "开发" as typeof m.label } : m,
      ),
    };
    expect(validateSquadDraft(duplicateName)).toContain("重复");

    const copy = createSquadCopySeed({
      ...valid,
      id: template.id as typeof valid.id,
      updatedAt: "2026-12-04T00:00:00.000Z",
    });
    expect(copy.id).toBe("");
    expect(copy.name).toBe("标准研发小队 副本");
    expect(copy.archivedAt).toBeNull();
  });
});
