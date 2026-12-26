import type { UsageProviderKind } from "@t3tools/contracts/usage";
import type { DailyTotals } from "@t3tools/shared/usageMerge";

export type LunaActivityHeatmapMode = "daily" | "weekly" | "cumulative";

export interface LunaHeatmapDayCell {
  readonly day: string;
  readonly tokens: number;
  readonly costUsd: number;
  readonly future: boolean;
  readonly level: 0 | 1 | 2 | 3 | 4;
}

export interface LunaHeatmapWeekColumn {
  readonly startDay: string;
  readonly endDay: string;
  readonly tokens: number;
  readonly cumulativeTokens: number;
  readonly costUsd: number;
  readonly filledRows: number;
}

export interface LunaHeatmapMonthLabel {
  readonly column: number;
  readonly label: string;
}

export interface LunaActivityHeatmapModel {
  readonly mode: LunaActivityHeatmapMode;
  readonly startDay: string;
  readonly untilDay: string;
  readonly columns: 53;
  readonly rows: 7;
  readonly days: ReadonlyArray<LunaHeatmapDayCell>;
  readonly weeks: ReadonlyArray<LunaHeatmapWeekColumn>;
  readonly months: ReadonlyArray<LunaHeatmapMonthLabel>;
  readonly maxDailyTokens: number;
  readonly maxWeeklyTokens: number;
  readonly maxCumulativeTokens: number;
  readonly windowTotalTokens: number;
  readonly windowTotalCostUsd: number;
}

const HEATMAP_COLUMNS = 53;
const HEATMAP_ROWS = 7;
const HEATMAP_DAY_COUNT = HEATMAP_COLUMNS * HEATMAP_ROWS;

function parseUtcDayMs(day: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return Number.NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  return Date.UTC(year, month - 1, date);
}

function formatUtcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function addUtcDays(dayMs: number, deltaDays: number): number {
  return dayMs + deltaDays * 86_400_000;
}

function computeHeatLevel(value: number, maxValue: number): 0 | 1 | 2 | 3 | 4 {
  if (value <= 0 || maxValue <= 0) return 0;
  const ratio = value / maxValue;
  if (ratio < 0.25) return 1;
  if (ratio < 0.5) return 2;
  if (ratio < 0.75) return 3;
  return 4;
}

function computeBarRows(value: number, maxValue: number): number {
  if (value <= 0 || maxValue <= 0) return 0;
  return Math.max(1, Math.min(HEATMAP_ROWS, Math.ceil((value / maxValue) * HEATMAP_ROWS)));
}

function formatMonthLabel(dayMs: number, locale: string): string {
  const month = new Date(dayMs).getUTCMonth() + 1;
  if (locale.toLowerCase().startsWith("zh")) {
    return `${month}月`;
  }
  return new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(
    new Date(dayMs),
  );
}

export function buildLunaActivityHeatmap(input: {
  readonly daily: ReadonlyArray<
    Pick<DailyTotals, "day" | "totalTokens" | "costUsd" | "byProvider">
  >;
  readonly untilDay: string;
  readonly mode: LunaActivityHeatmapMode;
  readonly provider?: UsageProviderKind | "all" | undefined;
  readonly locale?: string | undefined;
  readonly lifetimeTokens?: number | null | undefined;
}): LunaActivityHeatmapModel {
  const parsedUntil = parseUtcDayMs(input.untilDay);
  const untilMs = Number.isFinite(parsedUntil)
    ? parsedUntil
    : parseUtcDayMs(new Date().toISOString().slice(0, 10));
  const untilDay = formatUtcDay(untilMs);
  const weekday = new Date(untilMs).getUTCDay(); // 0 (Sun) .. 6 (Sat)
  const startMs = addUtcDays(untilMs, -(weekday + (HEATMAP_COLUMNS - 1) * HEATMAP_ROWS));
  const startDay = formatUtcDay(startMs);

  const byDay = new Map<string, { readonly tokens: number; readonly costUsd: number }>();
  let earlierTokens = 0;

  for (const row of input.daily) {
    let tokens = row.totalTokens;
    let costUsd = row.costUsd;
    if (input.provider && input.provider !== "all") {
      const providerEntry = row.byProvider.get(input.provider);
      tokens = providerEntry?.totalTokens ?? 0;
      costUsd = providerEntry?.costUsd ?? 0;
    }
    if (row.day < startDay) {
      if (tokens > 0) earlierTokens += tokens;
      continue;
    }
    if (row.day > untilDay) continue;
    const prev = byDay.get(row.day);
    byDay.set(row.day, {
      tokens: (prev?.tokens ?? 0) + Math.max(0, tokens),
      costUsd: (prev?.costUsd ?? 0) + Math.max(0, costUsd),
    });
  }

  let maxDailyTokens = 0;
  let windowTotalTokens = 0;
  let windowTotalCostUsd = 0;

  const rawDays: Array<{
    readonly day: string;
    readonly tokens: number;
    readonly costUsd: number;
    readonly future: boolean;
  }> = [];

  for (let i = 0; i < HEATMAP_DAY_COUNT; i += 1) {
    const dayMs = addUtcDays(startMs, i);
    const day = formatUtcDay(dayMs);
    const future = dayMs > untilMs;
    const found = future ? undefined : byDay.get(day);
    const tokens = found?.tokens ?? 0;
    const costUsd = found?.costUsd ?? 0;
    if (!future) {
      windowTotalTokens += tokens;
      windowTotalCostUsd += costUsd;
      if (tokens > maxDailyTokens) maxDailyTokens = tokens;
    }
    rawDays.push({ day, tokens, costUsd, future });
  }

  const days: ReadonlyArray<LunaHeatmapDayCell> = rawDays.map((cell) => ({
    ...cell,
    level: cell.future ? 0 : computeHeatLevel(cell.tokens, maxDailyTokens),
  }));

  const rawWeeks: Array<{
    readonly startDay: string;
    readonly endDay: string;
    readonly tokens: number;
    readonly costUsd: number;
  }> = [];
  let maxWeeklyTokens = 0;

  for (let col = 0; col < HEATMAP_COLUMNS; col += 1) {
    const base = col * HEATMAP_ROWS;
    let weekTokens = 0;
    let weekCostUsd = 0;
    for (let r = 0; r < HEATMAP_ROWS; r += 1) {
      const cell = rawDays[base + r]!;
      if (!cell.future) {
        weekTokens += cell.tokens;
        weekCostUsd += cell.costUsd;
      }
    }
    if (weekTokens > maxWeeklyTokens) maxWeeklyTokens = weekTokens;
    rawWeeks.push({
      startDay: rawDays[base]!.day,
      endDay: rawDays[base + HEATMAP_ROWS - 1]!.day,
      tokens: weekTokens,
      costUsd: weekCostUsd,
    });
  }

  let runningCumulative =
    typeof input.lifetimeTokens === "number" && input.lifetimeTokens > windowTotalTokens
      ? input.lifetimeTokens - windowTotalTokens
      : earlierTokens;
  const maxCumulativeTokens = runningCumulative + windowTotalTokens;

  const weeksWithCumulative = rawWeeks.map((week) => {
    runningCumulative += week.tokens;
    return {
      ...week,
      cumulativeTokens: runningCumulative,
    };
  });

  const weeks: ReadonlyArray<LunaHeatmapWeekColumn> = weeksWithCumulative.map((week) => ({
    ...week,
    filledRows:
      input.mode === "cumulative"
        ? computeBarRows(week.cumulativeTokens, maxCumulativeTokens)
        : computeBarRows(week.tokens, maxWeeklyTokens),
  }));

  const locale = input.locale ?? "zh-CN";
  const months: Array<LunaHeatmapMonthLabel> = [];
  let prevMonth = -1;
  for (let col = 0; col < HEATMAP_COLUMNS; col += 1) {
    const colMs = addUtcDays(startMs, col * HEATMAP_ROWS);
    const month = new Date(colMs).getUTCMonth();
    if (month !== prevMonth) {
      const last = months.at(-1);
      if (last && col - last.column < 3) {
        months.pop();
      }
      months.push({
        column: col,
        label: formatMonthLabel(colMs, locale),
      });
      prevMonth = month;
    }
  }

  return {
    mode: input.mode,
    startDay,
    untilDay,
    columns: HEATMAP_COLUMNS,
    rows: HEATMAP_ROWS,
    days,
    weeks,
    months,
    maxDailyTokens,
    maxWeeklyTokens,
    maxCumulativeTokens,
    windowTotalTokens,
    windowTotalCostUsd,
  };
}

export function extractRecentWindowSummary(input: {
  readonly daily: ReadonlyArray<
    Pick<DailyTotals, "day" | "totalTokens" | "costUsd" | "byProvider">
  >;
  readonly untilDay: string;
  readonly provider?: UsageProviderKind | "all" | undefined;
}): {
  readonly latestDayTokens: number;
  readonly latestDayCostUsd: number;
  readonly last30DaysTokens: number;
  readonly last30DaysCostUsd: number;
  readonly last30Days: ReadonlyArray<{
    readonly day: string;
    readonly tokens: number;
    readonly costUsd: number;
  }>;
  readonly max30DayCostUsd: number;
} {
  const parsedUntil = parseUtcDayMs(input.untilDay);
  const untilMs = Number.isFinite(parsedUntil)
    ? parsedUntil
    : parseUtcDayMs(new Date().toISOString().slice(0, 10));
  const byDay = new Map<string, { readonly tokens: number; readonly costUsd: number }>();

  for (const row of input.daily) {
    let tokens = row.totalTokens;
    let costUsd = row.costUsd;
    if (input.provider && input.provider !== "all") {
      const providerEntry = row.byProvider.get(input.provider);
      tokens = providerEntry?.totalTokens ?? 0;
      costUsd = providerEntry?.costUsd ?? 0;
    }
    const prev = byDay.get(row.day);
    byDay.set(row.day, {
      tokens: (prev?.tokens ?? 0) + Math.max(0, tokens),
      costUsd: (prev?.costUsd ?? 0) + Math.max(0, costUsd),
    });
  }

  const last30Days: Array<{
    readonly day: string;
    readonly tokens: number;
    readonly costUsd: number;
  }> = [];
  let last30DaysTokens = 0;
  let last30DaysCostUsd = 0;
  let max30DayCostUsd = 0;

  for (let offset = 29; offset >= 0; offset -= 1) {
    const day = formatUtcDay(addUtcDays(untilMs, -offset));
    const entry = byDay.get(day);
    const tokens = entry?.tokens ?? 0;
    const costUsd = entry?.costUsd ?? 0;
    last30Days.push({ day, tokens, costUsd });
    last30DaysTokens += tokens;
    last30DaysCostUsd += costUsd;
    if (costUsd > max30DayCostUsd) max30DayCostUsd = costUsd;
  }

  const latestActive =
    last30Days.toReversed().find((item) => item.tokens > 0 || item.costUsd > 0) ??
    last30Days.at(-1);

  return {
    latestDayTokens: latestActive?.tokens ?? 0,
    latestDayCostUsd: latestActive?.costUsd ?? 0,
    last30DaysTokens,
    last30DaysCostUsd,
    last30Days,
    max30DayCostUsd,
  };
}
