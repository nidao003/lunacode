import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import type { DailyTotals } from "@t3tools/shared/usageMerge";
import { describe, expect, it } from "vite-plus/test";

import { buildLunaActivityHeatmap, extractRecentWindowSummary } from "./lunaActivityHeatmap.logic";

function makeDailyRow(
  day: string,
  entries: Partial<Record<UsageProviderKind, { tokens: number; costUsd: number }>>,
): DailyTotals {
  const byProvider = new Map<
    UsageProviderKind,
    {
      readonly provider: UsageProviderKind;
      readonly driverKind: ProviderDriverKind;
      readonly totalTokens: number;
      readonly costUsd: number;
      readonly records: number;
      readonly sessions: number;
      readonly costShare: number;
      readonly tokenShare: number;
    }
  >();
  let totalTokens = 0;
  let costUsd = 0;
  for (const [provider, val] of Object.entries(entries)) {
    if (!val) continue;
    totalTokens += val.tokens;
    costUsd += val.costUsd;
    byProvider.set(provider as UsageProviderKind, {
      provider: provider as UsageProviderKind,
      driverKind: ProviderDriverKind.make(provider === "claude" ? "claudeAgent" : provider),
      totalTokens: val.tokens,
      costUsd: val.costUsd,
      records: 1,
      sessions: 1,
      costShare: 1,
      tokenShare: 1,
    });
  }
  return {
    day,
    totalTokens,
    costUsd,
    byProvider,
  } as unknown as DailyTotals;
}

describe("buildLunaActivityHeatmap", () => {
  it("builds a 53x7 grid aligned to untilDay with daily intensity and provider filtering", () => {
    const daily = [
      makeDailyRow("2026-12-01", {
        codex: { tokens: 100_000, costUsd: 1.2 },
        claude: { tokens: 400_000, costUsd: 4.0 },
      }),
      makeDailyRow("2026-12-06", {
        codex: { tokens: 500_000, costUsd: 6.0 },
      }),
    ];

    const allModel = buildLunaActivityHeatmap({
      daily,
      untilDay: "2026-12-06",
      mode: "daily",
      provider: "all",
      locale: "zh-CN",
    });

    expect(allModel.columns).toBe(53);
    expect(allModel.rows).toBe(7);
    expect(allModel.days).toHaveLength(371);
    expect(allModel.windowTotalTokens).toBe(1_000_000);
    expect(allModel.maxDailyTokens).toBe(500_000);
    expect(allModel.days.find((d) => d.day === "2026-12-06")?.level).toBe(4);
    expect(allModel.months.length).toBeGreaterThan(8);

    const codexModel = buildLunaActivityHeatmap({
      daily,
      untilDay: "2026-12-06",
      mode: "daily",
      provider: "codex",
      locale: "zh-CN",
    });
    expect(codexModel.windowTotalTokens).toBe(600_000);
    expect(codexModel.days.find((d) => d.day === "2026-12-01")?.tokens).toBe(100_000);
    expect(codexModel.days.find((d) => d.day === "2026-12-01")?.level).toBe(1);
  });

  it("computes weekly column bar heights and monotonic cumulative staircase", () => {
    const daily = [
      makeDailyRow("2026-11-22", { codex: { tokens: 100_000, costUsd: 1 } }),
      makeDailyRow("2026-11-29", { codex: { tokens: 400_000, costUsd: 4 } }),
      makeDailyRow("2026-12-06", { codex: { tokens: 500_000, costUsd: 5 } }),
    ];

    const weekly = buildLunaActivityHeatmap({
      daily,
      untilDay: "2026-12-06",
      mode: "weekly",
      provider: "codex",
    });
    expect(weekly.weeks.at(-1)?.filledRows).toBe(7);
    expect(weekly.weeks.at(-2)?.filledRows).toBe(6);

    const cumulative = buildLunaActivityHeatmap({
      daily,
      untilDay: "2026-12-06",
      mode: "cumulative",
      provider: "codex",
      lifetimeTokens: 2_000_000,
    });
    // Baseline 1M + 1M inside window = 2M at the end
    expect(cumulative.maxCumulativeTokens).toBe(2_000_000);
    expect(cumulative.weeks[0]?.cumulativeTokens).toBe(1_000_000);
    expect(cumulative.weeks.at(-1)?.cumulativeTokens).toBe(2_000_000);
    expect(cumulative.weeks.at(-1)?.filledRows).toBe(7);
  });
});

describe("extractRecentWindowSummary", () => {
  it("extracts 30-day totals and latest active day metrics per provider", () => {
    const daily = [
      makeDailyRow("2026-11-10", {
        claude: { tokens: 200_000, costUsd: 2.5 },
        codex: { tokens: 50_000, costUsd: 0.5 },
      }),
      makeDailyRow("2026-12-05", {
        claude: { tokens: 100_000, costUsd: 1.25 },
      }),
    ];

    const claude = extractRecentWindowSummary({
      daily,
      untilDay: "2026-12-06",
      provider: "claude",
    });
    expect(claude.last30Days).toHaveLength(30);
    expect(claude.last30DaysTokens).toBe(300_000);
    expect(claude.last30DaysCostUsd).toBeCloseTo(3.75);
    expect(claude.latestDayTokens).toBe(100_000);
    expect(claude.latestDayCostUsd).toBeCloseTo(1.25);
  });
});
