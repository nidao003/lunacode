import { useAtomValue } from "@effect/atom-react";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import {
  formatSubagentDisplayTitle,
  resolveSubagentMetadata,
  subagentCardDetail,
} from "@t3tools/client-runtime/state/subagent-display";
import { projectedSubagentsToRuntime } from "@t3tools/client-runtime/state/subagentRuntime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { useGT, useMessages } from "gt-react";
import { BotIcon, CheckIcon, GitForkIcon, MessageSquareIcon, SquareIcon } from "lucide-react";
import { lazy, Suspense, use, useState } from "react";

import { SideThreadsOpenContext, useSideThreadTrigger } from "../hooks/useSideThreadTrigger";
import { cn } from "~/lib/utils";
import { useProject, useThreadShell } from "../state/entities";
import { useLinkedThreadOpener } from "../state/linkedThreadView";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../state/server";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { Badge } from "../components/ui/badge";
import { InlineButton } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { toastManager } from "../components/ui/toast";
import { Tooltip, TooltipTrigger } from "../components/ui/tooltip";
import { AgentElapsed } from "../components/chat/AgentElapsed";
import { SubagentTooltipContent } from "../components/chat/SubagentTooltipContent";
import { EnvironmentSubagentAvatar } from "../components/chat/V2LifecycleRow";
import { ThreadHoverCardPopup } from "../components/ThreadHoverCard";
import { useLunaDelegationFocusStore } from "./lunaDelegationFocusStore";
const LazyLunaDelegationDialog = lazy(() =>
  import("./LunaDelegationDialog").then((m) => ({
    default: m.LunaDelegationDialog,
  })),
);
import {
  canStopDelegatedSubagent,
  formatDelegationGoalSnippet,
  formatDelegationStatusBadge,
} from "./lunaDelegationFanout.logic";

function isoOrNull(value: DateTime.Utc | null | undefined): string | null {
  return value ? DateTime.formatIso(value) : null;
}

export function LunaDelegationCard(props: {
  readonly parentRef: ScopedThreadRef;
  readonly item: Extract<OrchestrationV2TurnItem, { readonly type: "subagent" }>;
  readonly onOpenThread: (
    threadId: ThreadId,
    environmentId?: EnvironmentId,
    intent?: SideThreadOpenIntent,
  ) => void;
  readonly canOperateThread: boolean;
  readonly single?: boolean | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const environmentId = props.parentRef.environmentId;
  const agent = useAtomValue(
    environmentThreadDetails.threadAtom(props.parentRef),
    (thread) =>
      thread?.projection.subagents.find((candidate) => candidate.id === props.item.subagentId) ??
      null,
  );
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const parentThread = useThreadShell(props.parentRef)?.source;
  const childRef =
    props.item.childThreadId !== null
      ? scopeThreadRef(environmentId, props.item.childThreadId)
      : null;
  const childThread = useThreadShell(childRef)?.source;
  const parentProject = useProject(
    parentThread ? scopeProjectRef(environmentId, parentThread.projectId) : null,
  );
  const childProject = useProject(
    childThread ? scopeProjectRef(environmentId, childThread.projectId) : null,
  );

  const remote = props.item.remoteChild ?? agent?.remoteChild;
  const title = formatSubagentDisplayTitle(
    childThread?.title ?? agent?.title ?? props.item.title ?? gt`Subagent`,
  );
  const remoteOpener = useLinkedThreadOpener(props.parentRef, remote, title);
  const trigger = useSideThreadTrigger();
  const canOpen = use(SideThreadsOpenContext);
  const threadId = props.item.childThreadId;
  const open = !canOpen
    ? null
    : threadId !== null
      ? (intent: SideThreadOpenIntent) => props.onOpenThread(threadId, undefined, intent)
      : (remoteOpener?.open ?? null);
  const panel = threadId !== null || remoteOpener?.mode === "linked";

  const status = agent?.status ?? props.item.status;
  const badge = formatDelegationStatusBadge(status);
  const providerInstanceId = agent?.providerInstanceId ?? props.item.providerInstanceId;
  const provider = providers.find((candidate) => candidate.instanceId === providerInstanceId);
  const meta = resolveSubagentMetadata(
    {
      model: agent?.model ?? null,
      modelSelection:
        agent?.modelSelection ??
        (props.item.origin === "app_owned" ? childThread?.modelSelection : undefined),
      provider,
      parentThread,
      childThread,
      parentProject,
      childProject,
    },
    messages,
  );
  const providerDisplay = provider?.displayName ?? null;
  const goalText = agent?.prompt ?? props.item.prompt;
  const goalSnippet = formatDelegationGoalSnippet(goalText);
  const rawProgress = (agent?.progress ?? props.item.progress)?.trim();
  const rawResult = (agent?.result ?? props.item.result)?.trim();
  const settled =
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted";
  const detailPreview = subagentCardDetail(
    settled ? rawResult || rawProgress : rawProgress || rawResult,
  );
  const timing = {
    status,
    startedAt: isoOrNull(agent?.startedAt ?? props.item.startedAt),
    completedAt: isoOrNull(agent?.completedAt ?? props.item.completedAt),
  };

  const focusedId = useLunaDelegationFocusStore(
    (state) => state.focusedByThreadKey[scopedThreadKey(props.parentRef)] ?? null,
  );
  const focusSubagent = useLunaDelegationFocusStore((state) => state.focusSubagent);
  const isFocused = focusedId === props.item.subagentId;

  const runtimeAgent = agent ? projectedSubagentsToRuntime([agent])[0] : undefined;
  const canStop = props.canOperateThread && canStopDelegatedSubagent(agent, runtimeAgent?.status);
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn);
  const [stopping, setStopping] = useState(false);
  const [followUpOpen, setFollowUpOpen] = useState(false);

  const handleStop = async () => {
    if (!agent || stopping) return;
    setStopping(true);
    const result = await interruptTurn({
      environmentId,
      input: { threadId: agent.threadId, subagentId: agent.id },
    });
    setStopping(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not stop subagent` });
    }
  };

  return (
    <>
      <article
        data-v2-item-type="subagent"
        data-luna-delegation-card="true"
        data-luna-delegation-single={props.single ? "true" : undefined}
        data-focused={isFocused ? "true" : undefined}
        className={cn(
          "flex flex-col gap-1.5 rounded-lg border bg-background/85 px-3 py-2 text-left transition-colors",
          isFocused
            ? "border-primary/60 ring-1 ring-inset ring-primary/30"
            : status === "failed"
              ? "border-destructive/35"
              : "border-border/70",
        )}
      >
        <header className="flex items-center justify-between gap-2">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-3xs font-medium text-muted-foreground">
            <GitForkIcon aria-hidden="true" className="size-3 shrink-0" />
            <span className="truncate">
              {remote !== undefined ? gt`on ${remote.label}` : "委派子代理"}
            </span>
          </span>
          <Badge size="sm" variant={badge.variant}>
            {badge.label}
          </Badge>
        </header>

        <Tooltip>
          <TooltipTrigger
            delay={250}
            render={
              <div className="flex min-w-0 items-center gap-2">
                <EnvironmentSubagentAvatar
                  environmentId={environmentId}
                  providerInstanceId={providerInstanceId}
                  driver={props.item.driver}
                  remote={remote}
                  status={status}
                />
                <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
                  {title}
                </span>
                {meta.modelLabel ? (
                  <Badge size="sm" variant="outline" className="max-w-44 shrink">
                    <span className="truncate font-mono">
                      {providerDisplay
                        ? `${providerDisplay} · ${meta.modelLabel}`
                        : meta.modelLabel}
                    </span>
                  </Badge>
                ) : null}
                {meta.workspace.map((entry) => (
                  <Badge key={entry.label} size="sm" variant="secondary" className="shrink-0">
                    {entry.label}: {entry.value}
                  </Badge>
                ))}
              </div>
            }
          />
          <ThreadHoverCardPopup>
            <SubagentTooltipContent
              title={title}
              model={agent?.model ?? null}
              providerInstanceId={providerInstanceId}
              origin={props.item.origin}
              modelSelection={agent?.modelSelection}
              provider={provider}
              providers={providers}
              driver={props.item.driver}
              elapsed={
                runtimeAgent ? (
                  <AgentElapsed environmentId={environmentId} agent={runtimeAgent} />
                ) : (
                  <AgentElapsed environmentId={environmentId} agent={timing} />
                )
              }
              status={status}
              result={agent?.result ?? props.item.result}
              progress={agent?.progress ?? props.item.progress}
              parentThread={parentThread}
              childThread={childThread}
              parentProject={parentProject ?? undefined}
              childProject={childProject ?? undefined}
            />
          </ThreadHoverCardPopup>
        </Tooltip>

        {goalSnippet ? (
          <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
            {goalSnippet}
          </p>
        ) : null}

        {detailPreview ? (
          <div
            className={cn(
              "flex items-start gap-1.5 rounded-md border px-2 py-1 text-2xs leading-relaxed",
              status === "failed"
                ? "border-destructive/30 bg-destructive/5 text-destructive"
                : "border-border/50 bg-muted/30 text-foreground/85",
            )}
          >
            {status === "completed" ? (
              <CheckIcon aria-hidden="true" className="mt-0.5 size-3 shrink-0 text-success" />
            ) : status === "running" || status === "waiting" ? (
              <BotIcon aria-hidden="true" className="mt-0.5 size-3 shrink-0 text-info-foreground" />
            ) : (
              <MessageSquareIcon aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
            )}
            <span className="line-clamp-2 min-w-0 flex-1">{detailPreview}</span>
          </div>
        ) : null}

        <footer className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-2xs">
          <span className="text-muted-foreground tabular-nums">
            <AgentElapsed environmentId={environmentId} agent={timing} />
          </span>
          <div className="flex items-center gap-3">
            {open !== null ? (
              <InlineButton aria-label={gt`Open ${title}`} {...trigger(open, { panel })}>
                打开对话
              </InlineButton>
            ) : null}
            <InlineButton
              tone={isFocused ? "default" : "muted"}
              aria-pressed={isFocused}
              onClick={() => focusSubagent(props.parentRef, props.item.subagentId)}
            >
              详情
            </InlineButton>
            {canStop && agent ? (
              <InlineButton
                tone="destructive"
                disabled={stopping}
                aria-label={gt`Stop subagent ${title}`}
                onClick={() => void handleStop()}
              >
                {stopping ? (
                  <Spinner aria-hidden="true" size="xs" />
                ) : (
                  <SquareIcon aria-hidden="true" className="size-2.5 fill-current" />
                )}
                <span>{stopping ? "停止中" : "停止"}</span>
              </InlineButton>
            ) : null}
            {props.canOperateThread ? (
              <InlineButton
                tone="muted"
                data-luna-delegation-followup="true"
                onClick={() => setFollowUpOpen(true)}
              >
                追问
              </InlineButton>
            ) : null}
          </div>
        </footer>
      </article>
      {followUpOpen ? (
        <Suspense fallback={null}>
          <LazyLunaDelegationDialog
            open={followUpOpen}
            onOpenChange={setFollowUpOpen}
            environmentId={environmentId}
            parentThreadId={props.parentRef.threadId}
            projectId={parentThread?.projectId ?? null}
            canDelegateOnThread
            offersWorktree={Boolean(parentProject?.workspaceRoot || parentThread?.worktreePath)}
            defaultModelSelection={parentThread?.modelSelection ?? null}
            initialModelSelection={
              agent?.modelSelection ??
              childThread?.modelSelection ??
              parentThread?.modelSelection ??
              null
            }
            initialTitle={`追问：${title}`}
            initialExtraContext={[
              `上次委派任务：${title}`,
              goalText ? `原始目标：${goalText.slice(0, 400)}` : null,
              rawResult ? `上次结论摘要：${rawResult.slice(0, 600)}` : null,
            ]
              .filter((line): line is string => Boolean(line))
              .join("\n")}
          />
        </Suspense>
      ) : null}
    </>
  );
}
