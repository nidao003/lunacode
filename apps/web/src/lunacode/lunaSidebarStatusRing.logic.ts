import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";

export type SidebarStatusRingVariant =
  | "working"
  | "attention"
  | "input"
  | "failed"
  | "unread"
  | "none";

export type SidebarStatusRingTone =
  | "info"
  | "warning"
  | "indigo"
  | "destructive"
  | "primary"
  | "none";

export interface SidebarStatusRingState {
  readonly variant: SidebarStatusRingVariant;
  readonly breatheRow: boolean;
  readonly tone: SidebarStatusRingTone;
}

export function resolveSidebarStatusRing(input: {
  readonly status: ThreadListStatus;
  readonly isUnread: boolean;
  readonly isWoke: boolean;
}): SidebarStatusRingState {
  switch (input.status) {
    case "preparing":
    case "working":
      return { variant: "working", breatheRow: false, tone: "info" };
    case "approval":
      return { variant: "attention", breatheRow: true, tone: "warning" };
    case "input":
    case "request":
      return { variant: "input", breatheRow: true, tone: "indigo" };
    case "failed":
      return { variant: "failed", breatheRow: false, tone: "destructive" };
    case "limited":
      return { variant: "failed", breatheRow: false, tone: "warning" };
    default:
      if (input.isUnread || input.isWoke) {
        return { variant: "unread", breatheRow: false, tone: "primary" };
      }
      return { variant: "none", breatheRow: false, tone: "none" };
  }
}
