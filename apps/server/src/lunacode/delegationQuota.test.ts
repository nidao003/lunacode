import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  evaluateProviderDelegationQuota,
  formatQuotaExhaustedGuidance,
} from "./delegationQuota.ts";

const NOW = Date.parse("2026-12-04T12:00:00.000Z");
const FUTURE_RESET = "2026-12-04T15:00:00.000Z";
const PAST_RESET = "2026-12-04T11:00:00.000Z";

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
    models: [{ slug: "default-model", name: "Default", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
    ...(usageLimits ? { usageLimits } : {}),
    ...overrides,
  };
}

describe("delegationQuota", () => {
  it("returns unknown when usageLimits are missing or windows are expired", () => {
    const noLimits = makeProvider("claude-a", "claudeAgent");
    expect(evaluateProviderDelegationQuota(noLimits, NOW)).toEqual({ status: "unknown" });

    const expiredOnly = makeProvider("claude-expired", "claudeAgent", {
      checkedAt: "2026-12-04T11:00:00.000Z",
      windows: [
        {
          id: "session",
          kind: "session",
          label: "5-hour",
          usedPercent: 100,
          resetsAt: PAST_RESET,
        },
      ],
    });
    expect(evaluateProviderDelegationQuota(expiredOnly, NOW)).toEqual({ status: "unknown" });
  });

  it("classifies ok and tight thresholds across active windows", () => {
    const okProvider = makeProvider("codex-ok", "codex", {
      checkedAt: "2026-12-04T11:55:00.000Z",
      windows: [
        { id: "primary", kind: "session", label: "5h", usedPercent: 42.4, resetsAt: FUTURE_RESET },
        { id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 79.4 },
      ],
    });
    expect(evaluateProviderDelegationQuota(okProvider, NOW)).toEqual({
      status: "ok",
      maxUsedPercent: 79,
    });

    const tightProvider = makeProvider("codex-tight", "codex", {
      checkedAt: "2026-12-04T11:55:00.000Z",
      windows: [
        { id: "primary", kind: "session", label: "5h", usedPercent: 85, resetsAt: FUTURE_RESET },
        { id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 30 },
      ],
    });
    expect(evaluateProviderDelegationQuota(tightProvider, NOW)).toEqual({
      status: "tight",
      maxUsedPercent: 85,
      resetsAt: FUTURE_RESET,
    });
  });

  it("detects zeroSpendCap and model-scoped exhausted windows", () => {
    const zeroSpend = makeProvider("cursor-zero", "cursor", {
      checkedAt: "2026-12-04T11:55:00.000Z",
      windows: [],
      zeroSpendCap: true,
    });
    expect(evaluateProviderDelegationQuota(zeroSpend, NOW)).toEqual({
      status: "exhausted",
      exhaustedWindowLabel: "Zero spend cap",
    });

    const scoped = makeProvider("ag-scoped", "antigravity", {
      checkedAt: "2026-12-04T11:55:00.000Z",
      windows: [
        {
          id: "claude",
          kind: "session",
          label: "Claude 5h",
          usedPercent: 100,
          resetsAt: FUTURE_RESET,
          modelIds: ["claude-sonnet"],
        },
        {
          id: "gemini",
          kind: "session",
          label: "Gemini 5h",
          usedPercent: 20,
          resetsAt: FUTURE_RESET,
          modelIds: ["gemini-pro"],
        },
      ],
    });

    expect(evaluateProviderDelegationQuota(scoped, NOW, "claude-sonnet")).toEqual({
      status: "exhausted",
      maxUsedPercent: 100,
      resetsAt: FUTURE_RESET,
      exhaustedWindowLabel: "Claude 5h",
    });
    expect(evaluateProviderDelegationQuota(scoped, NOW, "gemini-pro")).toEqual({
      status: "ok",
      maxUsedPercent: 20,
      resetsAt: FUTURE_RESET,
    });
  });

  it("builds actionable exhaustion guidance prioritizing healthy eligible providers", () => {
    const target = makeProvider("claude-main", "claudeAgent", {
      checkedAt: "2026-12-04T11:55:00.000Z",
      windows: [
        {
          id: "session",
          kind: "session",
          label: "5-hour",
          usedPercent: 100,
          resetsAt: FUTURE_RESET,
        },
      ],
    });
    const tightAlt = makeProvider("codex-tight", "codex", {
      checkedAt: "2026-12-04T11:55:00.000Z",
      windows: [{ id: "primary", kind: "session", label: "5h", usedPercent: 88 }],
    });
    const okAlt = makeProvider("codex-fresh", "codex", {
      checkedAt: "2026-12-04T11:55:00.000Z",
      windows: [{ id: "primary", kind: "session", label: "5h", usedPercent: 15 }],
    });
    const disabledAlt = makeProvider(
      "cursor-disabled",
      "cursor",
      { checkedAt: "2026-12-04T11:55:00.000Z", windows: [] },
      { enabled: false },
    );
    const otherExhausted = makeProvider("ag-empty", "antigravity", {
      checkedAt: "2026-12-04T11:55:00.000Z",
      windows: [{ id: "g", kind: "session", label: "5h", usedPercent: 100 }],
    });

    const quota = evaluateProviderDelegationQuota(target, NOW);
    const message = formatQuotaExhaustedGuidance({
      targetProvider: target,
      quota,
      providers: [target, tightAlt, okAlt, disabledAlt, otherExhausted],
      now: NOW,
      eligibleInstanceIds: new Set(["claude-main", "codex-tight", "codex-fresh", "ag-empty"]),
    });

    expect(message).toContain("claude-main cached quota is exhausted (5-hour).");
    expect(message).toContain(`Resets at ${FUTURE_RESET}.`);
    expect(message).toContain("codex-fresh (15% used), codex-tight (88% used)");
    expect(message).not.toContain("cursor-disabled");
    expect(message).not.toContain("ag-empty");
  });
});
