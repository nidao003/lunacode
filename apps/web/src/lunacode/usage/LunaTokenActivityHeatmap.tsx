import type { UsageProviderKind } from "@t3tools/contracts/usage";
import { formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import type { DailyTotals } from "@t3tools/shared/usageMerge";
import { useLocale } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import {
  buildLunaActivityHeatmap,
  type LunaActivityHeatmapMode,
} from "./lunaActivityHeatmap.logic";

const MODE_OPTIONS: ReadonlyArray<{
  readonly id: LunaActivityHeatmapMode;
  readonly label: string;
}> = [
  { id: "daily", label: "每天" },
  { id: "weekly", label: "每周" },
  { id: "cumulative", label: "累计" },
];

const LEVEL_CLASSES: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: "bg-muted/55",
  1: "bg-primary/25",
  2: "bg-primary/48",
  3: "bg-primary/72",
  4: "bg-primary",
};

interface LunaTokenActivityHeatmapProps {
  readonly daily: ReadonlyArray<
    Pick<DailyTotals, "day" | "totalTokens" | "costUsd" | "byProvider">
  >;
  readonly untilDay: string;
  readonly provider?: UsageProviderKind | "all" | undefined;
  readonly lifetimeTokens?: number | null | undefined;
  readonly loading?: boolean | undefined;
  readonly title?: string | undefined;
}

export function LunaTokenActivityHeatmap({
  daily,
  untilDay,
  provider = "all",
  lifetimeTokens,
  loading = false,
  title = "Token 活动",
}: LunaTokenActivityHeatmapProps) {
  const locale = useLocale();
  const [mode, setMode] = useState<LunaActivityHeatmapMode>("daily");
  const [hoveredInfo, setHoveredInfo] = useState<{
    readonly title: string;
    readonly tokens: number;
    readonly costUsd: number;
  } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const userScrolledRef = useRef(false);

  const model = buildLunaActivityHeatmap({
    daily,
    untilDay,
    mode,
    provider,
    locale,
    lifetimeTokens,
  });

  // Align the 53-week grid to the trailing (most recent) week on mount
  // unless the user manually scrolled back into history.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aligns horizontal scroll container to latest week on mount
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || userScrolledRef.current) return;
    el.scrollLeft = Math.max(0, el.scrollWidth - el.clientWidth);
  }, []);

  const handleModeChange = (nextMode: LunaActivityHeatmapMode) => {
    userScrolledRef.current = false;
    setMode(nextMode);
    setHoveredInfo(null);
    queueMicrotask(() => {
      const el = scrollRef.current;
      if (el) {
        el.scrollLeft = Math.max(0, el.scrollWidth - el.clientWidth);
      }
    });
  };

  return (
    <section
      data-luna-activity-heatmap="true"
      data-luna-activity-mode={mode}
      className="rounded-xl border border-border/70 bg-card/60 p-4"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="text-sm font-medium text-foreground">{title}</h3>
          {hoveredInfo ? (
            <span className="truncate text-xs text-muted-foreground tabular-nums">
              {hoveredInfo.title} · {formatTokens(hoveredInfo.tokens)} Tokens
              {hoveredInfo.costUsd > 0 ? ` · ${formatUsd(hoveredInfo.costUsd, locale)} 估算` : ""}
            </span>
          ) : (
            <span className="text-2xs text-muted-foreground tabular-nums">
              近 53 周合计 {formatTokens(model.windowTotalTokens)} Tokens
              {loading ? " · 统计更新中" : ""}
            </span>
          )}
        </div>

        <div
          role="group"
          aria-label="切换 Token 活动视图"
          className="inline-flex items-center rounded-md border border-border/70 bg-background/70 p-0.5"
        >
          {MODE_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              data-luna-activity-mode-btn={option.id}
              onClick={() => handleModeChange(option.id)}
              className={cn(
                "cursor-pointer rounded px-2 py-0.5 text-2xs transition-colors",
                mode === option.id
                  ? "bg-accent font-medium text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          const atTrailing = el.scrollWidth - el.clientWidth - el.scrollLeft <= 12;
          userScrolledRef.current = !atTrailing;
        }}
        className="overflow-x-auto pb-1"
      >
        <div className="inline-flex min-w-full flex-col gap-1.5">
          <div
            className="grid gap-0.75"
            style={{ gridTemplateColumns: `repeat(${model.columns}, minmax(10px, 1fr))` }}
            onMouseLeave={() => setHoveredInfo(null)}
          >
            {model.weeks.map((week, colIndex) => (
              <div key={week.startDay} className="grid grid-rows-7 gap-0.75">
                {Array.from({ length: model.rows }, (_, rowIndex) => {
                  if (mode === "daily") {
                    const dayCell = model.days[colIndex * model.rows + rowIndex]!;
                    if (dayCell.future) {
                      return (
                        <span
                          key={dayCell.day}
                          aria-hidden="true"
                          className="aspect-square min-w-[10px] rounded-xs opacity-0"
                        />
                      );
                    }
                    return (
                      <button
                        key={dayCell.day}
                        type="button"
                        aria-label={`${dayCell.day}：${formatTokens(dayCell.tokens)} Tokens`}
                        onMouseEnter={() =>
                          setHoveredInfo({
                            title: dayCell.day,
                            tokens: dayCell.tokens,
                            costUsd: dayCell.costUsd,
                          })
                        }
                        onFocus={() =>
                          setHoveredInfo({
                            title: dayCell.day,
                            tokens: dayCell.tokens,
                            costUsd: dayCell.costUsd,
                          })
                        }
                        className={cn(
                          "aspect-square min-w-[10px] cursor-default rounded-xs transition-colors hover:ring-1 hover:ring-foreground/70",
                          LEVEL_CLASSES[dayCell.level],
                        )}
                      />
                    );
                  }

                  const filled = week.filledRows > 0 && rowIndex >= model.rows - week.filledRows;
                  const value = mode === "cumulative" ? week.cumulativeTokens : week.tokens;
                  const label =
                    mode === "cumulative" ? `累计至 ${week.endDay}` : `${week.startDay} 起一周`;
                  return (
                    <button
                      key={`${week.startDay}-${rowIndex}`}
                      type="button"
                      aria-label={`${label}：${formatTokens(value)} Tokens`}
                      onMouseEnter={() =>
                        setHoveredInfo({
                          title: label,
                          tokens: value,
                          costUsd: week.costUsd,
                        })
                      }
                      onFocus={() =>
                        setHoveredInfo({
                          title: label,
                          tokens: value,
                          costUsd: week.costUsd,
                        })
                      }
                      className={cn(
                        "aspect-square min-w-[10px] cursor-default rounded-xs transition-colors",
                        filled ? "bg-primary/80 hover:bg-primary" : "bg-muted/45",
                      )}
                    />
                  );
                })}
              </div>
            ))}
          </div>

          <div
            className="relative h-4 text-3xs text-muted-foreground select-none"
            style={{ minWidth: `${model.columns * 13}px` }}
          >
            {model.months.map((month) => (
              <span
                key={`${month.column}-${month.label}`}
                className="absolute top-0 whitespace-nowrap"
                style={{ left: `${(month.column / model.columns) * 100}%` }}
              >
                {month.label}
              </span>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
