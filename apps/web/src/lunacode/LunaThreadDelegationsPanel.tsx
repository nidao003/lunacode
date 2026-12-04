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
import {
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type ScopedThreadRef,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { useGT, useMessages } from "gt-react";
import { BotIcon, CheckIcon, MessageSquareIcon, SquareIcon } from "lucide-react";
import { use, useState } from "react";

import { AgentElapsed } from "../components/chat/AgentElapsed";
import { SubagentTooltipContent } from "../components/chat/SubagentTooltipContent";
import { ThreadDetailsSection } from "../components/chat/ThreadDetailsSection";
import { EnvironmentSubagentAvatar, SubagentElapsed } from "../components/chat/V2LifecycleRow";
import { ThreadHoverCardPopup } from "../components/ThreadHoverCard";
import { Badge } from "../components/ui/badge";
import { InlineButton } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { toastManager } from "../components/ui/toast";
import { Tooltip, TooltipTrigger } from "../components/ui/tooltip";
import { SideThreadsOpenContext, useSideThreadTrigger } from "../hooks/useSideThreadTrigger";
import { openSideThread } from "../lib/sideChatPane";
import { cn } from "~/lib/utils";
import { useProject, useThreadShell } from "../state/entities";
import { useLinkedThreadOpener } from "../state/linkedThreadView";
import { orchestrationEnvironment } from "../state/orchestration";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../state/server";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { LunaDelegationDialog } from "./LunaDelegationDialog";
import { buildThreadRouteParams } from "../threadRoutes";
import {
  canStopDelegatedSubagent,
  formatDelegationGoalSnippet,
  formatDelegationStatusBadge,
} from "./lunaDelegationFanout.logic";
import { useLunaDelegationFocusStore } from "./lunaDelegationFocusStore";
import {
  buildThreadDelegationsOverview,
  DEFAULT_VISIBLE_DELEGATIONS,
} from "./lunaThreadDelegations.logic";

const EMPTY_SUBAGENTS: ReadonlyArray<OrchestrationV2Subagent> = [];

function isoOrNull(value: DateTime.Utc | null | undefined): string | null {
  return value ? DateTime.formatIso(value) : null;
}

function LunaThreadDelegationRow(props: {
  readonly parentRef: ScopedThreadRef;
  readonly agent: OrchestrationV2Subagent;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly canOperateThread: boolean;
  readonly isFocused: boolean;
  readonly onFocus: (subagentId: OrchestrationV2Subagent["id"]) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const trigger = useSideThreadTrigger();
  const canOpen = use(SideThreadsOpenContext);

  const environmentId = props.parentRef.environmentId;
  const parentThread = useThreadShell(props.parentRef)?.source;
  const childRef =
    props.agent.childThreadId !== null
      ? scopeThreadRef(environmentId, props.agent.childThreadId)
      : null;
  const childThread = useThreadShell(childRef)?.source;
  const parentProject = useProject(
    parentThread ? scopeProjectRef(environmentId, parentThread.projectId) : null,
  );
  const childProject = useProject(
    childThread ? scopeProjectRef(environmentId, childThread.projectId) : null,
  );

  const title = formatSubagentDisplayTitle(
    childThread?.title ?? props.agent.title ?? gt("Subagent"),
  );
  const remoteOpener = useLinkedThreadOpener(props.parentRef, props.agent.remoteChild, title);
  const openLocal =
    childRef !== null
      ? (intent: SideThreadOpenIntent) =>
          openSideThread({
            threadRef: childRef,
            panelRef: props.parentRef,
            intent,
            navigate: (threadRef) =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(threadRef),
              }),
          })
      : null;
  const open = !canOpen ? null : (openLocal ?? remoteOpener?.open ?? null);
  const panel = childRef !== null || remoteOpener?.mode === "linked";

  const provider = props.providers.find(
    (candidate) => candidate.instanceId === props.agent.providerInstanceId,
  );
  const meta = resolveSubagentMetadata(
    {
      model: props.agent.model,
      modelSelection:
        props.agent.modelSelection ??
        (props.agent.origin === "app_owned" ? childThread?.modelSelection : undefined),
      provider,
      parentThread,
      childThread,
      parentProject,
      childProject,
    },
    messages,
  );
  const providerDisplay = provider?.displayName ?? null;
  const badge = formatDelegationStatusBadge(props.agent.status);
  const goalSnippet = formatDelegationGoalSnippet(props.agent.prompt, 96);
  const rawProgress = props.agent.progress?.trim();
  const rawResult = props.agent.result?.trim();
  const settled =
    props.agent.status === "completed" ||
    props.agent.status === "failed" ||
    props.agent.status === "cancelled" ||
    props.agent.status === "interrupted";
  const detailPreview = subagentCardDetail(
    settled ? rawResult || rawProgress : rawProgress || rawResult,
  );
  const timing = {
    status: props.agent.status,
    startedAt: isoOrNull(props.agent.startedAt),
    completedAt: isoOrNull(props.agent.completedAt),
  };

  const runtimeAgent = projectedSubagentsToRuntime([props.agent])[0];
  const canStop =
    props.canOperateThread && canStopDelegatedSubagent(props.agent, runtimeAgent?.status);
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn);
  const [stopping, setStopping] = useState(false);
  const [followUpOpen, setFollowUpOpen] = useState(false);

  const handleStop = async () => {
    if (stopping) return;
    setStopping(true);
    const result = await interruptTurn({
      environmentId,
      input: { threadId: props.agent.threadId, subagentId: props.agent.id },
    });
    setStopping(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt("Could not stop subagent") });
    }
  };

  return (
    <>
      <article
        data-luna-thread-delegation-row={props.agent.id}
        data-focused={props.isFocused ? "true" : undefined}
        className={cn(
          "flex flex-col gap-1.5 rounded-lg border bg-card/60 px-2.5 py-2 text-left transition-colors",
          props.isFocused
            ? "border-primary/60 ring-1 ring-inset ring-primary/30"
            : props.agent.status === "failed"
              ? "border-destructive/35"
              : "border-border/60",
        )}
      >
        <Tooltip>
          <TooltipTrigger
            delay={250}
            render={
              <div className="flex min-w-0 items-center gap-1.5">
                <EnvironmentSubagentAvatar
                  environmentId={environmentId}
                  providerInstanceId={props.agent.providerInstanceId}
                  driver={props.agent.driver}
                  remote={props.agent.remoteChild}
                  status={props.agent.status}
                />
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                  {title}
                </span>
                <Badge size="sm" variant={badge.variant}>
                  {badge.label}
                </Badge>
              </div>
            }
          />
          <ThreadHoverCardPopup>
            <SubagentTooltipContent
              title={title}
              model={props.agent.model}
              providerInstanceId={props.agent.providerInstanceId}
              origin={props.agent.origin}
              modelSelection={props.agent.modelSelection}
              provider={provider}
              providers={props.providers}
              driver={props.agent.driver}
              elapsed={
                runtimeAgent ? (
                  <AgentElapsed agent={runtimeAgent} />
                ) : (
                  <SubagentElapsed agent={timing} />
                )
              }
              status={props.agent.status}
              result={props.agent.result}
              progress={props.agent.progress}
              parentThread={parentThread}
              childThread={childThread}
              parentProject={parentProject ?? undefined}
              childProject={childProject ?? undefined}
            />
          </ThreadHoverCardPopup>
        </Tooltip>

        {meta.modelLabel ? (
          <div className="flex flex-wrap items-center gap-1">
            <Badge size="sm" variant="outline">
              <span className="max-w-44 truncate font-mono">
                {providerDisplay ? `${providerDisplay} · ${meta.modelLabel}` : meta.modelLabel}
              </span>
            </Badge>
            {meta.workspace.map((entry) => (
              <Badge key={entry.label} size="sm" variant="secondary">
                <span className="truncate">
                  {entry.label}: {entry.value}
                </span>
              </Badge>
            ))}
          </div>
        ) : null}

        {goalSnippet ? (
          <p className="line-clamp-2 text-2xs leading-relaxed text-muted-foreground">
            {goalSnippet}
          </p>
        ) : null}

        {detailPreview ? (
          <div
            className={cn(
              "flex items-start gap-1.5 rounded-md border px-2 py-1 text-2xs leading-relaxed",
              props.agent.status === "failed"
                ? "border-destructive/30 bg-destructive/5 text-destructive"
                : "border-border/40 bg-muted/25 text-foreground/80",
            )}
          >
            {props.agent.status === "completed" ? (
              <CheckIcon aria-hidden="true" className="mt-0.5 size-3 shrink-0 text-success" />
            ) : props.agent.status === "running" || props.agent.status === "waiting" ? (
              <BotIcon aria-hidden="true" className="mt-0.5 size-3 shrink-0 text-info-foreground" />
            ) : (
              <MessageSquareIcon aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
            )}
            <span className="line-clamp-2 min-w-0 flex-1">{detailPreview}</span>
          </div>
        ) : null}

        <footer className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-2xs">
          <span className="text-muted-foreground tabular-nums">
            <SubagentElapsed agent={timing} />
          </span>
          <div className="flex items-center gap-2.5">
            {open !== null ? (
              <InlineButton
                aria-label={gt("Open {title}", { title })}
                {...trigger(open, { panel })}
              >
                打开
              </InlineButton>
            ) : null}
            <InlineButton
              tone={props.isFocused ? "default" : "muted"}
              aria-pressed={props.isFocused}
              onClick={() => props.onFocus(props.agent.id)}
            >
              {props.isFocused ? "已定位" : "定位"}
            </InlineButton>
            {canStop ? (
              <InlineButton
                tone="destructive"
                disabled={stopping}
                aria-label={gt("Stop subagent {threadTitle}", { threadTitle: title })}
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
        <LunaDelegationDialog
          open={followUpOpen}
          onOpenChange={setFollowUpOpen}
          environmentId={environmentId}
          parentThreadId={props.parentRef.threadId}
          projectId={parentThread?.projectId ?? null}
          canDelegateOnThread
          offersWorktree={Boolean(parentProject?.workspaceRoot || parentThread?.worktreePath)}
          defaultModelSelection={parentThread?.modelSelection ?? null}
          initialModelSelection={
            props.agent.modelSelection ??
            childThread?.modelSelection ??
            parentThread?.modelSelection ??
            null
          }
          initialTitle={`追问：${title}`}
          initialExtraContext={[
            `上次委派任务：${title}`,
            props.agent.prompt ? `原始目标：${props.agent.prompt.slice(0, 400)}` : null,
            rawResult ? `上次结论摘要：${rawResult.slice(0, 600)}` : null,
          ]
            .filter((line): line is string => Boolean(line))
            .join("\n")}
        />
      ) : null}
    </>
  );
}

export function LunaThreadDelegationsPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const parentRef = scopeThreadRef(props.environmentId, props.threadId);
  const subagents = useAtomValue(
    environmentThreadDetails.threadAtom(parentRef),
    (thread) => thread?.projection.subagents ?? EMPTY_SUBAGENTS,
  );
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ??
    EMPTY_SERVER_PROVIDERS;
  const canOperateThread = useAtomValue(
    orchestrationEnvironment.stopWorkflow.permissionAtom(props.environmentId),
  );

  const focusedSubagentId = useLunaDelegationFocusStore(
    (state) => state.focusedByThreadKey[scopedThreadKey(parentRef)] ?? null,
  );
  const focusSubagent = useLunaDelegationFocusStore((state) => state.focusSubagent);
  const [showAll, setShowAll] = useState(false);

  if (subagents.length === 0) {
    return null;
  }

  const overview = buildThreadDelegationsOverview(subagents, {
    focusedSubagentId,
    showAll,
  });

  const handleFocusToggle = (subagentId: OrchestrationV2Subagent["id"]) => {
    focusSubagent(parentRef, focusedSubagentId === subagentId ? null : subagentId);
  };

  return (
    <ThreadDetailsSection
      headingId="thread-details-luna-delegations-heading"
      title="Bot 委派"
      separated
      actions={
        <div className="flex items-center gap-1">
          {overview.runningCount > 0 ? (
            <Badge size="sm" variant="info">
              运行 {overview.runningCount}
            </Badge>
          ) : null}
          {overview.completedCount > 0 ? (
            <Badge size="sm" variant="success">
              完成 {overview.completedCount}
            </Badge>
          ) : null}
          {overview.failedCount > 0 ? (
            <Badge size="sm" variant="destructive">
              失败 {overview.failedCount}
            </Badge>
          ) : null}
        </div>
      }
    >
      <div className="space-y-1.5" data-luna-thread-delegations="true">
        {overview.visible.map((agent) => (
          <LunaThreadDelegationRow
            key={agent.id}
            parentRef={parentRef}
            agent={agent}
            providers={providers}
            canOperateThread={canOperateThread}
            isFocused={focusedSubagentId === agent.id}
            onFocus={handleFocusToggle}
          />
        ))}
        {overview.total > DEFAULT_VISIBLE_DELEGATIONS ? (
          <InlineButton tone="muted" onClick={() => setShowAll((prev) => !prev)}>
            {showAll ? "收起" : `展开全部 (${overview.total})`}
          </InlineButton>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
