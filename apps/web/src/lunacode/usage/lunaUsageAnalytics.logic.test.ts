import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { MergedUsage } from "@t3tools/shared/usageMerge";
import { describe, expect, it } from "vite-plus/test";
import {
  buildProviderDonutSegments,
  buildTokenMixDonutSegments,
  computeOverallCacheHitRate,
  extractSparklinePoints,
  isolateProviderSelection,
  summarizeLocalThreadMetrics,
} from "./lunaUsageAnalytics.logic";

function makeMerged(overrides: Partial<MergedUsage> = {}): MergedUsage {
  return {
    costUsd: 12.5,
    uncachedInputTokens: 20_000,
    cachedInputTokens: 170_000,
    cacheCreationTokens: 10_000,
    outputTokens: 5_000,
    reasoningTokens: 1_200,
    totalTokens: 205_000,
    records: 42,
    sessions: 6,
    providers: [
      {
        provider: "claude",
        costUsd: 9.5,
        totalTokens: 180_000,
        records: 35,
        sessions: 5,
        costShare: 0.76,
        tokenShare: 180_000 / 205_000,
      },
      {
        provider: "codex",
        costUsd: 3.0,
        totalTokens: 25_000,
        records: 7,
        sessions: 1,
        costShare: 0.24,
        tokenShare: 25_000 / 205_000,
      },
    ],
    models: [],
    daily: [
      { day: "2026-12-02", costUsd: 4, totalTokens: 50_000, byProvider: new Map() },
      { day: "2026-12-03", costUsd: 8.5, totalTokens: 155_000, byProvider: new Map() },
    ],
    hourly: [],
    costQuality: {
      providerReportedShare: 1,
      modelPricedShare: 1,
      unpricedShare: 0,
      cacheSavingsUsd: 18.4,
      cacheSavingsStatus: "complete",
    },
    categoryCost: { input: 2, cacheRead: 4, cacheWrite: 1, output: 5.5, unsplit: 0 },
    speedCost: { standard: 12.5, fast: 0, ultrafast: 0, premium: 0 },
    duplicateSources: [],
    contributingEnvironments: [],
    contractMismatches: [],
    ...overrides,
  };
}

describe("lunaUsageAnalytics.logic", () => {
  it("computes cache hit rate accurately including cache writes in denominator", () => {
    const rate = computeOverallCacheHitRate(makeMerged());
    expect(rate).toBeCloseTo(170_000 / 200_000, 5);
    expect(
      computeOverallCacheHitRate(
        makeMerged({ cachedInputTokens: 0, uncachedInputTokens: 0, cacheCreationTokens: 0 }),
      ),
    ).toBeNull();
  });

  it("builds token mix and sorted provider donut segments", () => {
    const merged = makeMerged();
    const mix = buildTokenMixDonutSegments(merged);
    expect(mix.map((s) => s.key)).toEqual(["cacheRead", "cacheWrite", "uncachedInput", "output"]);
    expect(mix.find((s) => s.key === "output")?.secondaryLabel).toBe("含推理");

    const byProvider = buildProviderDonutSegments(merged, "tokens");
    expect(byProvider.map((s) => s.key)).toEqual(["claude", "codex"]);
    expect(byProvider[0]?.label).toBe("Claude Code");
  });

  it("toggles isolated provider filter on repeated clicks", () => {
    const providers = ["claude", "codex", "antigravity"] as const;
    const first = isolateProviderSelection(new Set(), "claude", providers);
    expect(first).toEqual(["codex", "antigravity"]);

    const second = isolateProviderSelection(new Set(first), "claude", providers);
    expect(second).toEqual([]);
  });

  it("extracts sparkline series and summarizes local thread activity", () => {
    expect(extractSparklinePoints(makeMerged(), "day")).toEqual([50_000, 155_000]);

    const threads = [
      {
        deletedAt: null,
        updatedAt: "2026-12-04T10:00:00.000Z",
        delegatedFrom: null,
        lineage: { relationshipToParent: "root" },
        runtime: { status: "completed", lastErrorClass: null },
      },
      {
        deletedAt: null,
        updatedAt: "2026-12-04T11:00:00.000Z",
        delegatedFrom: null,
        lineage: { relationshipToParent: "subagent" },
        runtime: { status: "failed", lastErrorClass: "usage_limit" },
      },
      {
        deletedAt: null,
        updatedAt: "2026-12-04T11:30:00.000Z",
        delegatedFrom: null,
        lineage: { relationshipToParent: "root" },
        runtime: { status: "failed", lastErrorClass: "provider_error" },
      },
      {
        deletedAt: null,
        updatedAt: "2026-11-01T00:00:00.000Z",
        delegatedFrom: null,
        lineage: { relationshipToParent: "root" },
        runtime: null,
      },
    ] as unknown as ReadonlyArray<EnvironmentThreadShell>;

    const since = Date.parse("2026-12-01T00:00:00.000Z");
    expect(summarizeLocalThreadMetrics(threads, since)).toEqual({
      activeThreads: 3,
      delegatedThreads: 1,
      failedThreads: 1,
      rateLimitedThreads: 1,
    });
  });
});
