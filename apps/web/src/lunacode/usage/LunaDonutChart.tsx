import { formatPercent } from "@t3tools/shared/usageFormat";
import { cn } from "~/lib/utils";
import type { LunaDonutSegment } from "./lunaUsageAnalytics.logic";

const RADIUS = 36;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

interface ComputedSlice extends LunaDonutSegment {
  readonly dashLength: number;
  readonly dashOffset: number;
}

export function LunaDonutChart({
  title,
  subtitle,
  centerValue,
  centerLabel,
  segments,
  formatValue,
  selectedKey = null,
  onSelectKey,
}: {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly centerValue: string;
  readonly centerLabel: string;
  readonly segments: readonly LunaDonutSegment[];
  readonly formatValue: (value: number) => string;
  readonly selectedKey?: string | null | undefined;
  readonly onSelectKey?: ((key: string) => void) | undefined;
}) {
  const slices: Array<ComputedSlice> = [];
  let cumulativeLength = 0;
  for (const segment of segments) {
    const dashLength = Math.max(0, segment.share * CIRCUMFERENCE);
    slices.push({
      ...segment,
      dashLength,
      dashOffset: -cumulativeLength,
    });
    cumulativeLength += dashLength;
  }

  return (
    <section
      className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card/60 p-4"
      data-luna-donut-chart={title}
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        {subtitle ? <span className="text-xs text-muted-foreground">{subtitle}</span> : null}
      </div>

      <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-center">
        <div className="relative size-28 shrink-0">
          <svg viewBox="0 0 96 96" className="size-full -rotate-90" role="img" aria-label={title}>
            <circle
              cx="48"
              cy="48"
              r={RADIUS}
              fill="none"
              stroke="var(--border)"
              strokeWidth="10"
              opacity={0.45}
            />
            {slices.map((slice) => {
              const dimmed = selectedKey !== null && selectedKey !== slice.key;
              return (
                <circle
                  key={slice.key}
                  cx="48"
                  cy="48"
                  r={RADIUS}
                  fill="none"
                  stroke={slice.color}
                  strokeWidth={selectedKey === slice.key ? 11.5 : 10}
                  strokeDasharray={`${slice.dashLength} ${CIRCUMFERENCE}`}
                  strokeDashoffset={slice.dashOffset}
                  strokeLinecap="butt"
                  className={cn(
                    "transition-opacity duration-150",
                    onSelectKey && "cursor-pointer",
                    dimmed ? "opacity-30" : "opacity-100",
                  )}
                  onClick={onSelectKey ? () => onSelectKey(slice.key) : undefined}
                />
              );
            })}
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-3 text-center">
            <span className="max-w-full truncate text-sm font-semibold text-foreground tabular-nums">
              {centerValue}
            </span>
            <span className="max-w-full truncate text-3xs text-muted-foreground">
              {centerLabel}
            </span>
          </div>
        </div>

        {slices.length === 0 ? (
          <p className="text-xs text-muted-foreground">暂无记录数据</p>
        ) : (
          <div className="grid min-w-0 flex-1 grid-cols-1 gap-2 sm:grid-cols-2">
            {slices.map((slice) => {
              const active = selectedKey === slice.key;
              const dimmed = selectedKey !== null && !active;
              const content = (
                <div className="flex min-w-0 items-start gap-2">
                  <span
                    aria-hidden="true"
                    className="mt-1 size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: slice.color }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-xs font-medium text-foreground">
                        {slice.label}
                      </span>
                      <span className="shrink-0 text-xs font-medium text-foreground tabular-nums">
                        {formatPercent(slice.share)}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-3xs text-muted-foreground tabular-nums">
                      {formatValue(slice.value)}
                      {slice.secondaryLabel ? ` · ${slice.secondaryLabel}` : ""}
                    </div>
                  </div>
                </div>
              );

              if (!onSelectKey) {
                return (
                  <div key={slice.key} className="rounded-md px-1.5 py-1">
                    {content}
                  </div>
                );
              }

              return (
                <button
                  key={slice.key}
                  type="button"
                  data-luna-donut-legend={slice.key}
                  aria-pressed={active}
                  onClick={() => onSelectKey(slice.key)}
                  className={cn(
                    "cursor-pointer rounded-md border px-2 py-1 text-left transition-colors",
                    active
                      ? "border-primary/50 bg-primary/10"
                      : "border-transparent hover:bg-muted/60",
                    dimmed && "opacity-55",
                  )}
                >
                  {content}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
