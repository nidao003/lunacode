import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "~/lib/utils";
import type { WorkLogEntry } from "../session-logic";
import { computeWorkRailProgress, formatWorkGroupMeta } from "./lunaWorkRail.logic";

export function LunaWorkGroupMetaPill({
  hiddenCount,
  durationMs,
  expanded,
}: {
  readonly hiddenCount: number;
  readonly durationMs?: number | undefined;
  readonly expanded: boolean;
}) {
  const meta = formatWorkGroupMeta(hiddenCount, durationMs);
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-3xs text-muted-foreground/80 tabular-nums">
      {meta ? <span>{meta}</span> : null}
      <ChevronRightIcon
        aria-hidden="true"
        className={cn("size-3 shrink-0 transition-transform duration-150", expanded && "rotate-90")}
      />
    </span>
  );
}

/**
 * Wraps the virtualized `<WorkLogList>` externally so `LegendList` row measurement
 * and scroll anchoring remain untouched while rendering a vertical completion rail.
 */
export function LunaWorkRailContainer({
  entries,
  children,
}: {
  readonly entries: ReadonlyArray<WorkLogEntry>;
  readonly children: ReactNode;
}) {
  const { hasFailure, ratio } = computeWorkRailProgress(entries);
  const showTrack = entries.length > 1;

  return (
    <div className="relative" data-luna-work-rail={showTrack ? "true" : "false"}>
      {showTrack ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1.5 bottom-1.5 left-[13px] z-10 w-[1.5px] overflow-hidden rounded-full bg-border/55"
        >
          <span
            data-luna-work-rail-fill="true"
            className={cn(
              "block h-full w-full origin-top transition-transform duration-200",
              hasFailure ? "bg-destructive/55" : ratio > 0 ? "bg-success/55" : "bg-transparent",
            )}
            style={{ transform: `scaleY(${ratio})` }}
          />
        </span>
      ) : null}
      {children}
    </div>
  );
}
