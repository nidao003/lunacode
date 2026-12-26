import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { MessageSquareIcon, MessagesSquareIcon } from "lucide-react";

import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { cn } from "~/lib/utils";
import { useLunaDiscussionDraftStore } from "./lunaDiscussionDraftStore";

export function LunaDraftModeSwitch({
  mode,
  activeProjectId = null,
}: {
  readonly mode: "single" | "discussion";
  readonly activeProjectId?: ProjectId | null | undefined;
}) {
  const navigate = useNavigate();
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();
  const setDraftProjectId = useLunaDiscussionDraftStore((state) => state.setProjectId);

  const switchToSingle = () => {
    if (mode === "single") return;
    if (defaultProjectRef) {
      void handleNewThread(defaultProjectRef);
      return;
    }
    void navigate({ to: "/" });
  };

  const switchToDiscussion = () => {
    if (mode === "discussion") return;
    if (activeProjectId) {
      setDraftProjectId(activeProjectId);
    }
    void navigate({ to: "/discussions/new" });
  };

  return (
    <div
      data-luna-draft-mode-switch="true"
      role="tablist"
      aria-label="创建模式切换"
      className="inline-flex items-center rounded-lg border border-border/75 bg-muted/60 p-0.5 shadow-xs"
    >
      <button
        type="button"
        role="tab"
        aria-selected={mode === "single"}
        data-luna-draft-mode="single"
        onClick={switchToSingle}
        className={cn(
          "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors",
          mode === "single"
            ? "bg-background text-foreground shadow-2xs"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <MessageSquareIcon aria-hidden="true" className="size-3.5" />
        <span>单人会话</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={mode === "discussion"}
        data-luna-draft-mode="discussion"
        onClick={switchToDiscussion}
        className={cn(
          "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors",
          mode === "discussion"
            ? "bg-background text-foreground shadow-2xs"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <MessagesSquareIcon aria-hidden="true" className="size-3.5" />
        <span>群聊讨论</span>
      </button>
    </div>
  );
}
