import type {
  OrchestrationV2Subagent,
  OrchestrationV2TurnItemStatus,
} from "@t3tools/contracts/orchestrationV2";

export type FanoutNodeStatus = "active" | "completed" | "failed" | "pending";

export interface DelegationFanoutEdge {
  readonly index: number;
  readonly id: string;
  readonly status: FanoutNodeStatus;
  readonly path: string;
  readonly targetY: number;
}

export interface DelegationFanoutViewModel {
  readonly totalCount: number;
  readonly activeCount: number;
  readonly pendingCount: number;
  readonly completedCount: number;
  readonly failedCount: number;
  readonly isActive: boolean;
  readonly svgWidth: number;
  readonly svgHeight: number;
  readonly hubX: number;
  readonly hubY: number;
  readonly targetX: number;
  readonly edges: ReadonlyArray<DelegationFanoutEdge>;
}

const DEFAULT_FANOUT_ROW_PITCH_PX = 40;
const FANOUT_SVG_WIDTH_PX = 48;
const FANOUT_HUB_X_PX = 12;
const FANOUT_TARGET_X_PX = 44;

function isSubagentStatusInFlight(status: OrchestrationV2TurnItemStatus): boolean {
  return status === "pending" || status === "running" || status === "waiting";
}

export function classifyFanoutStatus(status: OrchestrationV2TurnItemStatus): FanoutNodeStatus {
  switch (status) {
    case "running":
    case "waiting":
      return "active";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "pending":
    case "idle":
    case "cancelled":
    case "interrupted":
      return "pending";
  }
}

export function buildDelegationFanoutViewModel(
  agents: ReadonlyArray<{
    readonly item: { readonly id: string };
    readonly status: OrchestrationV2TurnItemStatus;
  }>,
  options?: {
    readonly rowPitchPx?: number | undefined;
  },
): DelegationFanoutViewModel {
  const rowPitchPx = Math.max(32, options?.rowPitchPx ?? DEFAULT_FANOUT_ROW_PITCH_PX);
  const totalCount = agents.length;
  const svgHeight = Math.max(rowPitchPx, totalCount * rowPitchPx);
  const hubY = svgHeight / 2;
  const c1x = FANOUT_HUB_X_PX + 16;
  const c2x = FANOUT_TARGET_X_PX - 14;

  let activeCount = 0;
  let pendingCount = 0;
  let completedCount = 0;
  let failedCount = 0;
  let hasInFlight = false;

  const edges: Array<DelegationFanoutEdge> = agents.map((entry, index) => {
    const status = classifyFanoutStatus(entry.status);
    if (isSubagentStatusInFlight(entry.status)) {
      hasInFlight = true;
    }
    if (status === "active") activeCount += 1;
    else if (status === "pending") pendingCount += 1;
    else if (status === "completed") completedCount += 1;
    else failedCount += 1;

    const targetY = index * rowPitchPx + rowPitchPx / 2;
    const path =
      totalCount === 1
        ? `M ${FANOUT_HUB_X_PX} ${hubY} L ${FANOUT_TARGET_X_PX} ${targetY}`
        : `M ${FANOUT_HUB_X_PX} ${hubY} C ${c1x} ${hubY}, ${c2x} ${targetY}, ${FANOUT_TARGET_X_PX} ${targetY}`;
    return {
      index,
      id: entry.item.id,
      status,
      path,
      targetY,
    };
  });

  return {
    totalCount,
    activeCount,
    pendingCount,
    completedCount,
    failedCount,
    isActive: hasInFlight,
    svgWidth: FANOUT_SVG_WIDTH_PX,
    svgHeight,
    hubX: FANOUT_HUB_X_PX,
    hubY,
    targetX: FANOUT_TARGET_X_PX,
    edges,
  };
}

/** Auto-expand delegation fan-out while in flight unless the user explicitly collapsed/expanded it. */
export function shouldAutoExpandDelegationGroup(input: {
  readonly isActive: boolean;
  readonly explicitUserChoice: boolean | null;
}): boolean {
  if (input.explicitUserChoice !== null) {
    return input.explicitUserChoice;
  }
  return input.isActive;
}

export function formatDelegationGoalSnippet(
  prompt: string | null | undefined,
  maxLength = 140,
): string | null {
  if (!prompt) return null;
  const lines = prompt
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("[Role:"));
  const joined = lines.slice(0, 2).join(" · ").replace(/\s+/g, " ").trim();
  if (!joined) return null;
  if (joined.length <= maxLength) return joined;
  return `${joined.slice(0, maxLength).trimEnd()}…`;
}

export interface DelegationStatusBadgeInfo {
  readonly label: string;
  readonly variant: "info" | "success" | "destructive" | "secondary";
}

export function formatDelegationStatusBadge(
  status: OrchestrationV2TurnItemStatus,
): DelegationStatusBadgeInfo {
  switch (status) {
    case "running":
      return { label: "运行中", variant: "info" };
    case "waiting":
      return { label: "等待中", variant: "info" };
    case "pending":
      return { label: "队列中", variant: "info" };
    case "completed":
      return { label: "已完成", variant: "success" };
    case "failed":
      return { label: "失败", variant: "destructive" };
    case "cancelled":
    case "interrupted":
      return { label: "已停止", variant: "secondary" };
    case "idle":
      return { label: "待唤醒", variant: "secondary" };
  }
}

export function canStopDelegatedSubagent(
  agent:
    | Pick<
        OrchestrationV2Subagent,
        "origin" | "driver" | "runId" | "nativeTaskRef" | "startedAt" | "status"
      >
    | null
    | undefined,
  nativeStatus?: string,
): boolean {
  if (!agent || !agent.startedAt) return false;
  if (agent.status !== "pending" && agent.status !== "running" && agent.status !== "waiting") {
    return false;
  }
  if (agent.origin === "app_owned") {
    return true;
  }
  return (
    agent.origin === "provider_native" &&
    agent.driver === "claudeAgent" &&
    agent.runId != null &&
    agent.nativeTaskRef?.strength === "strong" &&
    agent.nativeTaskRef.nativeId !== null &&
    (nativeStatus === undefined ||
      nativeStatus === "pending" ||
      nativeStatus === "running" ||
      nativeStatus === "waiting")
  );
}
