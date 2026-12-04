import type { OrchestrationV2Subagent, OrchestrationV2TurnItemStatus } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

export const DEFAULT_VISIBLE_DELEGATIONS = 4;

export interface ThreadDelegationsOverview {
  readonly total: number;
  readonly runningCount: number;
  readonly completedCount: number;
  readonly failedCount: number;
  readonly ordered: ReadonlyArray<OrchestrationV2Subagent>;
  readonly visible: ReadonlyArray<OrchestrationV2Subagent>;
  readonly hiddenCount: number;
}

function isDelegationInFlight(status: OrchestrationV2TurnItemStatus): boolean {
  return status === "pending" || status === "running" || status === "waiting";
}

/**
 * Sorts delegated subagents (active/in-flight first, then most recently updated),
 * summarizes status counts, and caps default rows while keeping any focused row visible.
 */
export function buildThreadDelegationsOverview(
  subagents: ReadonlyArray<OrchestrationV2Subagent>,
  options?: {
    readonly focusedSubagentId?: string | null | undefined;
    readonly showAll?: boolean | undefined;
    readonly maxVisible?: number | undefined;
  },
): ThreadDelegationsOverview {
  const ordered = [...subagents].sort((left, right) => {
    const leftActive = isDelegationInFlight(left.status) ? 0 : 1;
    const rightActive = isDelegationInFlight(right.status) ? 0 : 1;
    if (leftActive !== rightActive) return leftActive - rightActive;
    const updatedDiff =
      DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt);
    if (updatedDiff !== 0) return updatedDiff;
    const leftStarted = left.startedAt ? DateTime.toEpochMillis(left.startedAt) : 0;
    const rightStarted = right.startedAt ? DateTime.toEpochMillis(right.startedAt) : 0;
    if (leftStarted !== rightStarted) return rightStarted - leftStarted;
    return right.id.localeCompare(left.id);
  });

  let runningCount = 0;
  let completedCount = 0;
  let failedCount = 0;
  for (const agent of ordered) {
    if (isDelegationInFlight(agent.status)) {
      runningCount += 1;
    } else if (agent.status === "completed") {
      completedCount += 1;
    } else if (agent.status === "failed") {
      failedCount += 1;
    }
  }

  const maxVisible = Math.max(1, options?.maxVisible ?? DEFAULT_VISIBLE_DELEGATIONS);
  const showAll = options?.showAll === true;

  let visible: ReadonlyArray<OrchestrationV2Subagent>;
  if (showAll || ordered.length <= maxVisible) {
    visible = ordered;
  } else {
    const sliced = ordered.slice(0, maxVisible);
    const focusedId = options?.focusedSubagentId;
    if (focusedId && !sliced.some((agent) => agent.id === focusedId)) {
      const focusedAgent = ordered.find((agent) => agent.id === focusedId);
      visible = focusedAgent ? [...sliced.slice(0, maxVisible - 1), focusedAgent] : sliced;
    } else {
      visible = sliced;
    }
  }

  return {
    total: ordered.length,
    runningCount,
    completedCount,
    failedCount,
    ordered,
    visible,
    hiddenCount: Math.max(0, ordered.length - visible.length),
  };
}
