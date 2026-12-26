import type { OrchestrationV2TurnItemStatus } from "@t3tools/contracts/orchestrationV2";
import type { ReactNode } from "react";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { cn } from "~/lib/utils";
import {
  buildDelegationFanoutViewModel,
  type FanoutNodeStatus,
} from "./lunaDelegationFanout.logic";

type FanoutAgentEntry = {
  readonly item: { readonly id: string };
  readonly status: OrchestrationV2TurnItemStatus;
};

function edgeStrokeColorClass(status: FanoutNodeStatus): string {
  switch (status) {
    case "active":
      return "text-info-foreground";
    case "completed":
      return "text-success";
    case "failed":
      return "text-destructive";
    case "pending":
      return "text-muted-foreground/45";
  }
}

export function LunaDelegationMiniProgress({
  agents,
}: {
  readonly agents: ReadonlyArray<FanoutAgentEntry>;
}) {
  const vm = buildDelegationFanoutViewModel(agents);
  if (vm.totalCount <= 1) return null;

  const donePct = (vm.completedCount / vm.totalCount) * 100;
  const activePct = ((vm.activeCount + vm.pendingCount) / vm.totalCount) * 100;
  const failedPct = (vm.failedCount / vm.totalCount) * 100;

  return (
    <span
      aria-hidden="true"
      data-luna-fanout-mini="true"
      className="mt-1 flex h-1 w-28 max-w-full overflow-hidden rounded-full bg-muted/70"
    >
      {donePct > 0 ? (
        <span className="h-full bg-success/80" style={{ width: `${donePct}%` }} />
      ) : null}
      {activePct > 0 ? (
        <span className="h-full bg-info-foreground/75" style={{ width: `${activePct}%` }} />
      ) : null}
      {failedPct > 0 ? (
        <span className="h-full bg-destructive/80" style={{ width: `${failedPct}%` }} />
      ) : null}
    </span>
  );
}

export function LunaDelegationFanoutPanel({
  agents,
  rowPitchPx,
  titleOverride,
  children,
}: {
  readonly agents: ReadonlyArray<FanoutAgentEntry>;
  readonly rowPitchPx?: number | undefined;
  readonly titleOverride?: string | undefined;
  readonly children: ReactNode;
}) {
  const vm = buildDelegationFanoutViewModel(agents, { rowPitchPx });

  const summaryParts: Array<string> = [];
  if (vm.activeCount > 0) summaryParts.push(`运行中 ${vm.activeCount}`);
  if (vm.completedCount > 0) summaryParts.push(`完成 ${vm.completedCount}`);
  if (vm.failedCount > 0) summaryParts.push(`失败 ${vm.failedCount}`);
  if (vm.pendingCount > 0 && vm.activeCount === 0 && vm.completedCount === 0) {
    summaryParts.push(`队列中 ${vm.pendingCount}`);
  }

  const headerTitle =
    titleOverride ?? (vm.totalCount === 1 ? "单次委派" : `并行委派 · ${vm.totalCount} 个子代理`);

  const hubToneClass = vm.isActive
    ? "text-info-foreground"
    : vm.failedCount > 0 && vm.completedCount === 0
      ? "text-destructive"
      : "text-success";

  return (
    <div
      data-luna-fanout-panel="true"
      data-luna-fanout-active={vm.isActive ? "true" : "false"}
      data-luna-fanout-single={vm.totalCount === 1 ? "true" : undefined}
      className="mt-1 mb-1 rounded-xl border border-border/60 bg-card/35 p-2"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2 px-1 text-3xs text-muted-foreground">
        <span className="font-medium text-foreground/85">{headerTitle}</span>
        {summaryParts.length > 0 ? (
          <span className="tabular-nums">{summaryParts.join(" · ")}</span>
        ) : null}
      </div>

      <div className="flex items-stretch gap-1">
        <div className="hidden shrink-0 flex-col items-center justify-center sm:flex">
          <div className="flex items-center">
            {/* Antumi-inspired compact main-conversation HUD orb */}
            <div className="flex w-14 flex-col items-center gap-1 text-center">
              <div className="relative flex size-10 items-center justify-center">
                <svg
                  aria-hidden="true"
                  width={40}
                  height={40}
                  viewBox="0 0 40 40"
                  className={cn("size-10", hubToneClass)}
                >
                  <circle
                    cx={20}
                    cy={20}
                    r={18}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1}
                    strokeDasharray="2 3"
                    className="opacity-45"
                  />
                  <circle
                    cx={20}
                    cy={20}
                    r={13}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1}
                    className="opacity-25"
                  />
                  {vm.isActive ? (
                    <circle
                      cx={20}
                      cy={20}
                      r={10}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.25}
                      data-luna-fanout-hub-pulse="true"
                      ref={observeVisibleAnimation}
                      className="opacity-65 motion-safe:animate-luna-sidebar-breathe"
                    />
                  ) : null}
                  <circle cx={20} cy={20} r={5} fill="currentColor" />
                </svg>
              </div>
              <span className="text-3xs font-medium text-foreground/75">主对话</span>
            </div>

            <div className="flex w-12 shrink-0 items-center justify-center">
              <svg
                aria-hidden="true"
                width={vm.svgWidth}
                height={vm.svgHeight}
                viewBox={`0 0 ${vm.svgWidth} ${vm.svgHeight}`}
                className="overflow-visible"
              >
                {vm.edges.map((edge) => {
                  const colorClass = edgeStrokeColorClass(edge.status);
                  const isEdgeActive = edge.status === "active";
                  return (
                    <g key={edge.id}>
                      <path
                        d={edge.path}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.5}
                        strokeLinecap="round"
                        strokeDasharray={
                          isEdgeActive ? "4 4" : edge.status === "pending" ? "2 3" : undefined
                        }
                        data-luna-fanout-edge={edge.status}
                        ref={isEdgeActive ? observeVisibleAnimation : undefined}
                        className={cn(
                          colorClass,
                          isEdgeActive && "motion-safe:animate-luna-dash-flow",
                        )}
                      />
                      <circle
                        cx={vm.targetX}
                        cy={edge.targetY}
                        r={2.5}
                        fill="currentColor"
                        className={colorClass}
                      />
                    </g>
                  );
                })}

                <circle
                  cx={vm.hubX}
                  cy={vm.hubY}
                  r={3.5}
                  fill="currentColor"
                  className={hubToneClass}
                />
              </svg>
            </div>
          </div>
        </div>

        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </div>
  );
}
