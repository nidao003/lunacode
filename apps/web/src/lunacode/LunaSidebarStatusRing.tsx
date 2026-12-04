import type { ReactNode } from "react";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { cn } from "~/lib/utils";
import type { SidebarStatusRingState } from "./lunaSidebarStatusRing.logic";

function ringStrokeColorClass(tone: SidebarStatusRingState["tone"]): string {
  switch (tone) {
    case "info":
      return "text-info-foreground";
    case "warning":
      return "text-warning-foreground";
    case "indigo":
      return "text-guest-foreground";
    case "destructive":
      return "text-destructive";
    case "primary":
      return "text-primary/75";
    case "none":
      return "";
  }
}

export function LunaSidebarStatusRing({
  state,
  children,
}: {
  readonly state: SidebarStatusRingState;
  readonly children: ReactNode;
}) {
  if (state.variant === "none") {
    return children;
  }

  const strokeColor = ringStrokeColorClass(state.tone);
  const isWorking = state.variant === "working";
  const showDot = state.variant === "attention" || state.variant === "input";

  return (
    <span
      data-luna-status-ring={state.variant}
      className="relative inline-flex size-5 shrink-0 items-center justify-center"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 20 20"
        ref={isWorking ? observeVisibleAnimation : undefined}
        className={cn(
          "pointer-events-none absolute inset-0 size-5",
          strokeColor,
          isWorking && "motion-safe:animate-luna-sidebar-ring-spin",
        )}
      >
        <circle
          cx="10"
          cy="10"
          r="8.75"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeDasharray={
            isWorking
              ? "18 37"
              : state.variant === "failed"
                ? "10 6"
                : state.variant === "unread"
                  ? "3 3"
                  : undefined
          }
        />
      </svg>
      <span className="relative z-10 inline-flex items-center justify-center">{children}</span>
      {showDot ? (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute top-0 right-0 z-20 size-1.5 rounded-full ring-1 ring-background",
            state.tone === "warning" ? "bg-warning-foreground" : "bg-guest-foreground",
          )}
        />
      ) : null}
    </span>
  );
}

export function LunaSidebarAttentionOverlay({
  state,
  isActive,
  isSelected,
}: {
  readonly state: SidebarStatusRingState;
  readonly isActive: boolean;
  readonly isSelected: boolean;
}) {
  if (!state.breatheRow || isActive || isSelected) {
    return null;
  }

  const isWarning = state.tone === "warning";

  return (
    <span
      aria-hidden="true"
      data-luna-attention-overlay={state.variant}
      className="pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-md"
    >
      <span
        ref={observeVisibleAnimation}
        className={cn(
          "motion-safe:animate-luna-sidebar-breathe absolute inset-0 motion-reduce:opacity-45",
          isWarning ? "bg-warning/16" : "bg-guest/15",
        )}
      />
      <span
        className={cn(
          "absolute inset-y-1 left-0 w-0.5 rounded-full",
          isWarning ? "bg-warning-foreground/80" : "bg-guest-foreground/80",
        )}
      />
    </span>
  );
}
