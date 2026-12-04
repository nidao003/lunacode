import type { ComposerDispatchMode } from "@t3tools/client-runtime/state/composer-dispatch";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { cn } from "~/lib/utils";
import {
  buildComposerSendCardOptions,
  type BuildComposerSendCardOptionsInput,
  type ComposerSendCardOption,
  type ComposerSendCardOptionId,
} from "./lunaComposerSendCard.logic";

export const SEND_CARD_OPEN_DELAY_MS = 300;
export const SEND_CARD_CLOSE_GRACE_MS = 120;

function clearTimerRefs(
  openTimerRef: RefObject<number | null>,
  closeTimerRef: RefObject<number | null>,
) {
  if (openTimerRef.current !== null) {
    window.clearTimeout(openTimerRef.current);
    openTimerRef.current = null;
  }
  if (closeTimerRef.current !== null) {
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  }
}

interface LunaComposerSendCardProps extends BuildComposerSendCardOptionsInput {
  readonly disabled: boolean;
  readonly onSubmitWithMode: (mode: ComposerDispatchMode) => void;
  readonly onInterrupt: () => void;
  readonly onSendToNewThread?: () => void;
  readonly onToggleKeepFullHistory?: () => void;
  readonly children: ReactNode;
}

export function LunaComposerSendCard({
  disabled,
  onSubmitWithMode,
  onInterrupt,
  onSendToNewThread,
  onToggleKeepFullHistory,
  children,
  ...optionInput
}: LunaComposerSendCardProps) {
  const [open, setOpen] = useState(false);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const options = disabled ? [] : buildComposerSendCardOptions(optionInput);
  const visibleOpen = open && !disabled && options.length > 0;

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pending hover open/close timers on disable or unmount
  useEffect(() => {
    if (disabled) {
      clearTimerRefs(openTimerRef, closeTimerRef);
    }
    return () => clearTimerRefs(openTimerRef, closeTimerRef);
  }, [disabled]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window Escape keydown while the send-options menu is open
  useEffect(() => {
    if (!visibleOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        clearTimerRefs(openTimerRef, closeTimerRef);
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visibleOpen]);

  const scheduleOpen = (pointerType: string) => {
    if (pointerType !== "mouse" || disabled || options.length === 0) return;
    clearCloseTimer();
    if (visibleOpen || openTimerRef.current !== null) return;
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      setOpen(true);
    }, SEND_CARD_OPEN_DELAY_MS);
  };

  const scheduleClose = () => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (!visibleOpen || closeTimerRef.current !== null) return;
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
    }, SEND_CARD_CLOSE_GRACE_MS);
  };

  const handleOptionSelect = (optionId: ComposerSendCardOptionId) => {
    clearTimerRefs(openTimerRef, closeTimerRef);
    setOpen(false);
    switch (optionId) {
      case "send":
        onSubmitWithMode("auto");
        break;
      case "steer":
        onSubmitWithMode("steer");
        break;
      case "queue":
        onSubmitWithMode("queue");
        break;
      case "restart":
        onSubmitWithMode("restart");
        break;
      case "interrupt":
        onInterrupt();
        break;
      case "send-new-thread":
        onSendToNewThread?.();
        break;
      case "toggle-compact":
        onToggleKeepFullHistory?.();
        break;
    }
  };

  return (
    <span
      className="relative inline-flex"
      onPointerEnter={(event) => scheduleOpen(event.pointerType)}
      onPointerLeave={scheduleClose}
    >
      {children}
      {visibleOpen ? (
        <div
          role="menu"
          aria-label="发送方式"
          data-luna-send-card="true"
          className="absolute right-0 bottom-full z-50 mb-2 w-60 rounded-xl bg-foreground p-1.5 text-background shadow-lg ring-1 ring-border/20"
          onPointerEnter={clearCloseTimer}
          onPointerLeave={scheduleClose}
        >
          <div className="px-2 py-1 text-3xs font-medium text-background/60">选择发送方式</div>
          <div className="flex flex-col gap-0.5">
            {options.map((option: ComposerSendCardOption) => (
              <button
                key={option.id}
                type="button"
                role="menuitem"
                data-luna-send-option={option.id}
                onPointerDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.stopPropagation();
                  handleOptionSelect(option.id);
                }}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-background/50",
                  option.tone === "destructive"
                    ? "text-destructive hover:bg-destructive/15"
                    : option.primary
                      ? "bg-background/12 text-background hover:bg-background/20"
                      : "text-background/90 hover:bg-background/14",
                )}
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-medium leading-tight">{option.label}</span>
                  <span className="mt-0.5 block truncate text-3xs leading-tight text-background/65">
                    {option.description}
                  </span>
                </span>
                {option.shortcut ? (
                  <kbd className="shrink-0 rounded bg-background/15 px-1.5 py-0.5 font-sans text-3xs font-medium text-background/85">
                    {option.shortcut}
                  </kbd>
                ) : null}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </span>
  );
}
