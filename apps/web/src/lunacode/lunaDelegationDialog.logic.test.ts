import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  buildDelegationProviderCandidates,
  DELEGATION_ROLES,
  enrichWorkflowChoices,
  evaluateCachedProviderQuota,
} from "./lunaDelegationDialog.logic.ts";

const NOW = Date.parse("2026-12-04T12:00:00.000Z");
const FUTURE_RESET = "2026-12-04T16:00:00.000Z";

function makeProvider(
  instanceId: string,
  driver: string,
  usageLimits?: ServerProvider["usageLimits"],
  overrides: Partial<ServerProvider> = {},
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
    ...overrides,
  };
}

describe("lunaDelegationDialog.logic", () => {
  it("exposes clear Chinese delegation role options", () => {
    expect(DELEGATION_ROLES.map((r) => r.value)).toEqual([
      "implementation",
      "research",
      "review",
      "test",
      "design",
      "general",
    ]);
  });

  it("evaluates cached provider quotas without probing and sorts healthy providers first", () => {
    const exhausted = makeProvider("claude-empty", "claudeAgent", {
      checkedAt: new Date(NOW).toISOString(),
      windows: [
        { id: "session", kind: "session", label: "5h", usedPercent: 100, resetsAt: FUTURE_RESET },
      ],
    });
    const tight = makeProvider("gemini-tight", "antigravity", {
      checkedAt: new Date(NOW).toISOString(),
      windows: [
        { id: "session", kind: "session", label: "5h", usedPercent: 86, resetsAt: FUTURE_RESET },
      ],
    });
    const healthy = makeProvider("codex-fresh", "codex", {
      checkedAt: new Date(NOW).toISOString(),
      windows: [
        { id: "session", kind: "session", label: "5h", usedPercent: 20, resetsAt: FUTURE_RESET },
      ],
    });
    const disabled = makeProvider("cursor-off", "cursor", undefined, { enabled: false });

    expect(evaluateCachedProviderQuota(exhausted, NOW).status).toBe("exhausted");
    expect(evaluateCachedProviderQuota(tight, NOW).status).toBe("tight");
    expect(evaluateCachedProviderQuota(healthy, NOW).label).toBe("剩余 80%");

    const ordered = buildDelegationProviderCandidates([exhausted, tight, healthy, disabled], NOW);
    expect(ordered.map((c) => c.provider.instanceId)).toEqual([
      "codex-fresh",
      "gemini-tight",
      "claude-empty",
    ]);
  });

  it("enriches workflows with .flow.json bot roster metadata", () => {
    const enriched = enrichWorkflowChoices(
      [
        { name: "bug-repro-fix", version: 1, triggers: ["manual"] },
        { name: "plain-script", version: 2, triggers: [] },
      ],
      [
        {
          name: "bug-repro-fix.flow.json",
          source: JSON.stringify({
            schemaVersion: 1,
            name: "bug-repro-fix",
            version: 1,
            description: "复现并并行修复",
            bots: {
              scout: { label: "苏探", runtimeMode: "approval-required", workspace: "root" },
              coder: { label: "鲁匠", runtimeMode: "auto-accept-edits", workspace: "worktree" },
            },
            triggers: [{ kind: "manual" }],
            nodes: [{ id: "done", kind: "end", label: "完成", outcome: "complete" }],
            edges: [{ id: "e1", from: "trigger", to: "done" }],
          }),
        },
      ],
    );

    expect(enriched[0]).toEqual({
      name: "bug-repro-fix",
      version: 1,
      description: "复现并并行修复",
      botCount: 2,
      botLabels: ["苏探", "鲁匠"],
    });
    expect(enriched[1]?.botCount).toBe(0);
  });
});
