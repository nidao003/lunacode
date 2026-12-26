import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { BotIcon, LocateFixedIcon, MessageSquarePlusIcon, PlusIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { Button } from "../components/ui/button";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { useProject } from "../state/entities";
import { useLunaDelegationFocusStore } from "./lunaDelegationFocusStore";
const LazyLunaDelegationDialog = lazy(() =>
  import("./LunaDelegationDialog").then((m) => ({
    default: m.LunaDelegationDialog,
  })),
);
import { buildSubagentFollowUpDraft } from "./lunaSubagentFollowUp.logic";

export type SubagentPanelThreadSummary = Pick<
  OrchestrationV2ThreadShell,
  "projectId" | "worktreePath" | "branch" | "modelSelection"
>;

export function useLunaFocusedSubagent(threadRef: ScopedThreadRef) {
  const threadKey = scopedThreadKey(threadRef);
  const focusedSubagentId = useLunaDelegationFocusStore(
    (state) => state.focusedByThreadKey[threadKey] ?? null,
  );
  const focusSubagent = useLunaDelegationFocusStore((state) => state.focusSubagent);
  const toggleFocus = (subagentId: OrchestrationV2Subagent["id"]) => {
    focusSubagent(threadRef, focusedSubagentId === subagentId ? null : subagentId);
  };
  return { focusedSubagentId, toggleFocus };
}

export function LunaSubagentRowExtraActions(props: {
  readonly threadRef: ScopedThreadRef;
  readonly currentThread: SubagentPanelThreadSummary | null;
  readonly subagent: OrchestrationV2Subagent | null;
  readonly title: string;
  readonly initialModelSelection: ModelSelection | null;
  readonly canOperate: boolean;
  readonly isFocused: boolean;
  readonly onToggleFocus: (subagentId: OrchestrationV2Subagent["id"]) => void;
}) {
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const project = useProject(
    props.currentThread
      ? {
          environmentId: props.threadRef.environmentId,
          projectId: props.currentThread.projectId,
        }
      : null,
  );

  const subagent = props.subagent;
  if (!subagent) return null;

  const followUpDraft = buildSubagentFollowUpDraft({
    title: props.title,
    subagent,
  });
  const canFollowUp = props.canOperate && props.currentThread !== null;
  const offersWorktree = Boolean(project?.workspaceRoot || props.currentThread?.worktreePath);

  return (
    <>
      <SharedTooltipTrigger
        render={
          <Button
            data-subagent-action=""
            data-luna-subagent-locate="true"
            variant="ghost"
            size="icon-micro"
            aria-label={props.isFocused ? "取消时间线定位" : "定位时间线委派卡"}
            aria-pressed={props.isFocused}
            onClick={(event) => {
              event.stopPropagation();
              props.onToggleFocus(subagent.id);
            }}
            className="relative"
          >
            <LocateFixedIcon
              aria-hidden
              className={props.isFocused ? "size-3.5 text-primary" : "size-3.5"}
            />
          </Button>
        }
        label={props.isFocused ? "取消定位" : "在时间线定位"}
      />
      {canFollowUp ? (
        <SharedTooltipTrigger
          render={
            <Button
              data-subagent-action=""
              data-luna-subagent-followup="true"
              variant="ghost"
              size="icon-micro"
              aria-label={`追问 ${props.title}`}
              onClick={(event) => {
                event.stopPropagation();
                setFollowUpOpen(true);
              }}
              className="relative"
            >
              <MessageSquarePlusIcon aria-hidden className="size-3.5" />
            </Button>
          }
          label="追问（继续委派）"
        />
      ) : null}
      {followUpOpen && props.currentThread ? (
        <Suspense fallback={null}>
          <LazyLunaDelegationDialog
            open={followUpOpen}
            onOpenChange={setFollowUpOpen}
            environmentId={props.threadRef.environmentId}
            parentThreadId={props.threadRef.threadId}
            projectId={props.currentThread.projectId}
            canDelegateOnThread
            offersWorktree={offersWorktree}
            defaultModelSelection={props.currentThread.modelSelection}
            initialModelSelection={
              props.initialModelSelection ?? props.currentThread.modelSelection
            }
            initialTitle={followUpDraft.title}
            initialExtraContext={followUpDraft.extraContext}
          />
        </Suspense>
      ) : null}
    </>
  );
}

export function LunaSubagentDelegateButton(props: {
  readonly threadRef: ScopedThreadRef;
  readonly currentThread: SubagentPanelThreadSummary | null;
  readonly canOperate: boolean;
  readonly variant?: "footer" | "empty";
}) {
  const [open, setOpen] = useState(false);
  const project = useProject(
    props.currentThread
      ? {
          environmentId: props.threadRef.environmentId,
          projectId: props.currentThread.projectId,
        }
      : null,
  );

  if (!props.canOperate || !props.currentThread) {
    return null;
  }

  const offersWorktree = Boolean(project?.workspaceRoot || props.currentThread.worktreePath);

  return (
    <>
      {props.variant === "empty" ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-luna-subagents-delegate="true"
          onClick={() => setOpen(true)}
        >
          <BotIcon aria-hidden className="size-3.5" />
          <span>委派子代理 / 交给团队</span>
        </Button>
      ) : (
        <Button
          type="button"
          size="micro"
          variant="ghost"
          data-luna-subagents-delegate="true"
          onClick={() => setOpen(true)}
        >
          <PlusIcon aria-hidden className="size-3" />
          <span>委派</span>
        </Button>
      )}
      {open ? (
        <Suspense fallback={null}>
          <LazyLunaDelegationDialog
            open={open}
            onOpenChange={setOpen}
            environmentId={props.threadRef.environmentId}
            parentThreadId={props.threadRef.threadId}
            projectId={props.currentThread.projectId}
            canDelegateOnThread
            offersWorktree={offersWorktree}
            defaultModelSelection={props.currentThread.modelSelection}
          />
        </Suspense>
      ) : null}
    </>
  );
}
