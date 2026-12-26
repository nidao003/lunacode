import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import {
  type LunaAgentAccessMode,
  type LunaAgentPreset,
  LunaAgentPresetId,
  type LunaSquad,
} from "@t3tools/contracts/lunaAgents";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2DelegationRole } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { LUNA_AGENT_TEMPLATES } from "@t3tools/shared/lunaAgentTemplates";
import { summarizeSquadTopology } from "@t3tools/shared/lunaSquadCompiler";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  AlertCircleIcon,
  BotIcon,
  KanbanSquareIcon,
  LockIcon,
  PlayIcon,
  SendIcon,
  UsersIcon,
  WrenchIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { toastManager } from "../components/ui/toast";
import { cn, randomUUID } from "~/lib/utils";
import { delegateTaskCommand } from "../state/orchestration";
import { useEnvironmentQuery } from "../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { LunaSquadLaunchDialog } from "./agents/LunaSquadLaunchDialog";
import { useLunaDelegationFocusStore } from "./lunaDelegationFocusStore";
import { resolveLunaProviderModels, useLunaMergedSettings } from "./lunaModelOptions";
import { LunaNativeModelOptionList } from "./LunaModelSelectItems";
import {
  buildDelegationProviderCandidates,
  DELEGATION_ROLES,
  evaluateCachedProviderQuota,
} from "./lunaDelegationDialog.logic";

export type DelegationDialogTab = "single" | "squad";

export interface LunaDelegationDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly parentThreadId: ThreadId | null;
  readonly projectId: ProjectId | null;
  readonly canDelegateOnThread: boolean;
  readonly offersWorktree: boolean;
  readonly defaultModelSelection: ModelSelection | null;
  readonly getDraftPrompt?: (() => string) | undefined;
  readonly initialTab?: DelegationDialogTab | undefined;
  readonly initialPresetId?: string | undefined;
  readonly initialTitle?: string | undefined;
  readonly initialGoal?: string | undefined;
  readonly initialExtraContext?: string | undefined;
  readonly initialModelSelection?: ModelSelection | null | undefined;
}

export function LunaDelegationTriggerButton(props: {
  readonly environmentId: EnvironmentId;
  readonly parentThreadId: ThreadId | null;
  readonly projectId: ProjectId | null;
  readonly canDelegateOnThread: boolean;
  readonly offersWorktree: boolean;
  readonly defaultModelSelection: ModelSelection | null;
  readonly getDraftPrompt?: (() => string) | undefined;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="委派子代理或交给团队"
            data-luna-delegate-launcher="true"
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => setOpen(true)}
          />
        }
        label="委派子代理 / 交给团队"
      >
        <BotIcon aria-hidden="true" />
      </SharedTooltipTrigger>

      {open ? (
        <LunaDelegationDialog
          open={open}
          onOpenChange={setOpen}
          environmentId={props.environmentId}
          parentThreadId={props.parentThreadId}
          projectId={props.projectId}
          canDelegateOnThread={props.canDelegateOnThread}
          offersWorktree={props.offersWorktree}
          defaultModelSelection={props.defaultModelSelection}
          getDraftPrompt={props.getDraftPrompt}
        />
      ) : null}
    </>
  );
}

export function LunaDelegationDialog(props: LunaDelegationDialogProps) {
  const navigate = useNavigate();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [tab, setTab] = useState<DelegationDialogTab>(
    () => props.initialTab ?? (props.canDelegateOnThread ? "single" : "squad"),
  );

  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ??
    EMPTY_SERVER_PROVIDERS;

  const hasLunaAgentsApi = typeof serverEnvironment.lunaAgents === "function";
  const hasLunaSquadsApi = typeof serverEnvironment.lunaSquads === "function";
  const savedAgentsQuery = useEnvironmentQuery(
    hasLunaAgentsApi
      ? serverEnvironment.lunaAgents({ environmentId: props.environmentId, input: {} })
      : null,
  );
  const savedSquadsQuery = useEnvironmentQuery(
    hasLunaSquadsApi
      ? serverEnvironment.lunaSquads({ environmentId: props.environmentId, input: {} })
      : null,
  );

  const savedAgents: ReadonlyArray<LunaAgentPreset> = savedAgentsQuery.data?.agents ?? [];
  const savedAgentIds = new Set(savedAgents.map((a) => a.id));
  const templateChoices: ReadonlyArray<LunaAgentPreset> = LUNA_AGENT_TEMPLATES.filter(
    (tpl) => !savedAgentIds.has(tpl.id),
  ).map((tpl) => ({
    ...tpl,
    updatedAt: "",
  }));
  const allPresets = [...savedAgents, ...templateChoices];
  const initialPreset = props.initialPresetId
    ? (allPresets.find((p) => p.id === props.initialPresetId) ?? null)
    : null;

  const seedModelSelection = props.initialModelSelection ?? props.defaultModelSelection;
  const candidates = buildDelegationProviderCandidates(
    providers,
    nowMs,
    initialPreset?.providerInstanceId ?? seedModelSelection?.instanceId ?? null,
  );
  const [selectedInstanceId, setSelectedInstanceId] = useState<string>(
    () =>
      initialPreset?.providerInstanceId ??
      seedModelSelection?.instanceId ??
      candidates[0]?.provider.instanceId ??
      "",
  );
  const settings = useLunaMergedSettings(props.environmentId);
  const selectedCandidate =
    candidates.find((candidate) => candidate.provider.instanceId === selectedInstanceId) ??
    candidates[0] ??
    null;

  const [selectedModelSlug, setSelectedModelSlug] = useState<string>(
    () =>
      initialPreset?.model ??
      props.initialModelSelection?.model ??
      selectedCandidate?.defaultModelSlug ??
      "",
  );
  const resolvedModels = resolveLunaProviderModels({
    provider: selectedCandidate?.provider,
    settings,
    selectedModelSlug,
  });
  const availableModels = resolvedModels.models;
  const activeModelSlug = availableModels.some((m) => m.slug === selectedModelSlug)
    ? selectedModelSlug
    : (resolvedModels.defaultModelSlug ??
      selectedCandidate?.defaultModelSlug ??
      availableModels[0]?.slug ??
      "");

  const selectedModelQuota = selectedCandidate
    ? evaluateCachedProviderQuota(selectedCandidate.provider, nowMs, activeModelSlug || undefined)
    : null;
  const healthyAlternatives = candidates.filter(
    (candidate) =>
      candidate.provider.instanceId !== selectedCandidate?.provider.instanceId &&
      candidate.quota.status !== "exhausted",
  );

  const [selectedPresetKey, setSelectedPresetKey] = useState<string>(
    () => props.initialPresetId ?? "",
  );
  const activePreset = allPresets.find((p) => p.id === selectedPresetKey) ?? null;

  const [accessMode, setAccessMode] = useState<LunaAgentAccessMode>(
    () => initialPreset?.accessMode ?? "develop",
  );
  const [role, setRole] = useState<OrchestrationV2DelegationRole>(
    () => initialPreset?.delegationRole ?? "implementation",
  );
  const [title, setTitle] = useState(() => props.initialTitle ?? initialPreset?.name ?? "");
  const [goal, setGoal] = useState(
    () => props.initialGoal ?? props.getDraftPrompt?.().trim() ?? "",
  );
  const [extraContext, setExtraContext] = useState(() => props.initialExtraContext ?? "");
  const [inWorktree, setInWorktree] = useState(
    () => initialPreset?.accessMode !== "read-only" && initialPreset?.isolation === "worktree",
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canDelegatePermission = useAtomValue(
    delegateTaskCommand.permissionAtom(props.environmentId),
  );
  const delegateTask = useAtomCommand(delegateTaskCommand, {
    label: "composer delegate task",
    reportFailure: false,
  });
  const canCreateTask = useAtomValue(
    serverEnvironment.createLunaTask.permissionAtom(props.environmentId),
  );
  const createLunaTask = useAtomCommand(serverEnvironment.createLunaTask, {
    label: "convert squad delegation to task",
    reportFailure: false,
  });
  const [convertingSquadId, setConvertingSquadId] = useState<string | null>(null);

  const [launchingSquad, setLaunchingSquad] = useState<LunaSquad | null>(null);

  const focusSubagent = useLunaDelegationFocusStore((state) => state.focusSubagent);

  const handleSelectPreset = (presetId: string) => {
    setSelectedPresetKey(presetId);
    const preset = allPresets.find((p) => p.id === presetId) ?? null;
    if (!preset) {
      setAccessMode("develop");
      return;
    }
    setAccessMode(preset.accessMode);
    setRole(preset.delegationRole);
    setTitle((cur) => (cur.trim() ? cur : preset.name));
    if (preset.accessMode === "read-only") {
      setInWorktree(false);
    } else if (preset.isolation === "worktree") {
      setInWorktree(true);
    }
    if (preset.providerInstanceId) {
      const hasCandidate = candidates.some(
        (c) => c.provider.instanceId === preset.providerInstanceId,
      );
      if (hasCandidate) {
        setSelectedInstanceId(preset.providerInstanceId);
      }
    }
    if (preset.model) {
      setSelectedModelSlug(preset.model);
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (submitting) return;
    if (nextOpen) {
      setNowMs(Date.now());
    }
    props.onOpenChange(nextOpen);
  };

  const handleFillDraft = () => {
    const draft = props.getDraftPrompt?.().trim() ?? "";
    if (!draft) return;
    setGoal(draft);
  };

  const convertSquadToTask = async (squad: LunaSquad) => {
    if (convertingSquadId || !canCreateTask) return;
    const draft = props.getDraftPrompt?.().trim() ?? "";
    const firstLine = draft.split(/\r?\n/)[0]?.trim() ?? "";
    const taskTitle = (firstLine || `${squad.name} 协作任务`).slice(0, 80);
    setConvertingSquadId(squad.id);
    setError(null);
    const res = await createLunaTask({
      environmentId: props.environmentId,
      input: {
        title: TrimmedNonEmptyString.make(taskTitle),
        details: draft,
        ...(props.projectId ? { projectId: props.projectId } : {}),
        executor: { kind: "squad", squadId: squad.id },
      },
    });
    setConvertingSquadId(null);
    if (res._tag === "Failure") {
      if (!isAtomCommandInterrupted(res)) {
        setError(String(squashAtomCommandFailure(res)));
      }
      return;
    }
    toastManager.add({
      type: "success",
      title: `已转为看板任务 #${res.value.task.shortId}`,
    });
    props.onOpenChange(false);
    void navigate({
      to: "/tasks",
      search: { task: res.value.task.id },
    });
  };

  const submitSingleDelegation = async () => {
    if (
      submitting ||
      !props.canDelegateOnThread ||
      !props.parentThreadId ||
      !selectedCandidate ||
      !activeModelSlug ||
      !goal.trim() ||
      !canDelegatePermission ||
      selectedModelQuota?.status === "exhausted"
    ) {
      return;
    }
    setSubmitting(true);
    setError(null);
    const fullTask = [goal.trim(), extraContext.trim()].filter(Boolean).join("\n\n");
    const isSavedOnServer = activePreset !== null && savedAgentIds.has(activePreset.id);

    const result = await delegateTask({
      environmentId: props.environmentId,
      input: {
        commandId: CommandId.make(`web:delegate:${randomUUID()}`),
        parentThreadId: props.parentThreadId,
        task: fullTask,
        ...(title.trim() ? { title: title.trim() } : {}),
        role,
        modelSelection: {
          instanceId: ProviderInstanceId.make(selectedCandidate.provider.instanceId),
          model: activeModelSlug,
        } as ModelSelection,
        isolation:
          props.offersWorktree && inWorktree && accessMode !== "read-only" ? "worktree" : "shared",
        accessMode,
        ...(isSavedOnServer && activePreset
          ? { agentPresetId: LunaAgentPresetId.make(activePreset.id) }
          : {}),
        ...(activePreset
          ? {
              agentName: activePreset.name,
              agentPrompt: activePreset.prompt,
            }
          : {}),
        creationSource: "web",
      },
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      setError(isAtomCommandInterrupted(result) ? null : String(squashAtomCommandFailure(result)));
      return;
    }
    focusSubagent(
      { environmentId: props.environmentId, threadId: props.parentThreadId },
      result.value.taskId,
    );
    toastManager.add({
      type: "success",
      title: accessMode === "read-only" ? "已派发只读委派子代理" : "已派发委派子代理",
      description: `${selectedCandidate.displayName} · ${activeModelSlug}`,
    });
    props.onOpenChange(false);
  };

  const draftPromptAvailable = (props.getDraftPrompt?.().trim().length ?? 0) > 0;
  const squads = (savedSquadsQuery.data?.squads ?? []).filter((squad) => squad.archivedAt == null);

  return (
    <>
      <Dialog open={props.open} onOpenChange={handleOpenChange}>
        <DialogPopup className="max-w-xl" data-luna-delegation-dialog="true">
          <DialogHeader>
            <DialogTitle>委派子代理 / 交给团队</DialogTitle>
            <DialogDescription>
              在当前会话内派发子代理回传结论，或直接交给已编排的团队协同执行。
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <div className="space-y-4">
              <div
                role="tablist"
                aria-label="委派方式切换"
                className="grid grid-cols-2 gap-1 rounded-lg border border-border/70 bg-muted/40 p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "single"}
                  data-luna-delegation-tab="single"
                  onClick={() => setTab("single")}
                  className={cn(
                    "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-colors",
                    tab === "single"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <BotIcon aria-hidden="true" className="size-3.5" />
                  <span>委派子代理</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "squad"}
                  data-luna-delegation-tab="squad"
                  onClick={() => setTab("squad")}
                  className={cn(
                    "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-colors",
                    tab === "squad"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <UsersIcon aria-hidden="true" className="size-3.5" />
                  <span>交给团队</span>
                </button>
              </div>

              {tab === "single" ? (
                <div className="space-y-3" data-luna-delegation-panel="single">
                  {!props.canDelegateOnThread ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning-surface px-3 py-2 text-xs text-warning-foreground">
                      <span>
                        发送首条消息后可在当前会话委派子代理，或切换到「交给团队」直接发起团队协作。
                      </span>
                      <Button size="xs" variant="outline" onClick={() => setTab("squad")}>
                        交给团队
                      </Button>
                    </div>
                  ) : null}

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-muted-foreground">
                        智能体角色预设（可选）
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Badge size="sm" variant={accessMode === "read-only" ? "info" : "outline"}>
                          {accessMode === "read-only" ? (
                            <LockIcon className="size-2.5" />
                          ) : (
                            <WrenchIcon className="size-2.5" />
                          )}
                          <span>
                            {accessMode === "read-only"
                              ? "只读边界 (plan + approval-required)"
                              : "开发模式"}
                          </span>
                        </Badge>
                      </div>
                    </div>
                    <select
                      aria-label="选择智能体角色预设"
                      data-luna-delegation-preset-select="true"
                      value={selectedPresetKey}
                      onChange={(e) => handleSelectPreset(e.target.value)}
                      disabled={submitting}
                      className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
                    >
                      <option value="">不套用预设（手动配置角色与权限）</option>
                      {savedAgents.length > 0 ? (
                        <optgroup label="我的智能体档案">
                          {savedAgents.map((agent) => (
                            <option key={agent.id} value={agent.id}>
                              {agent.name} ({agent.accessMode === "read-only" ? "只读" : "开发"})
                            </option>
                          ))}
                        </optgroup>
                      ) : null}
                      {templateChoices.length > 0 ? (
                        <optgroup label="内置角色模板">
                          {templateChoices.map((tpl) => (
                            <option key={tpl.id} value={tpl.id}>
                              {tpl.name} ({tpl.accessMode === "read-only" ? "只读" : "开发"})
                            </option>
                          ))}
                        </optgroup>
                      ) : null}
                    </select>
                  </div>

                  {candidates.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                      暂无已启用的可用 Provider，请先在设置中启用并完成认证。
                    </p>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <label className="block space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-muted-foreground">
                              目标 Provider / 账号
                            </span>
                            {selectedModelQuota ? (
                              <Badge size="sm" variant={selectedModelQuota.badgeVariant}>
                                {selectedModelQuota.label}
                              </Badge>
                            ) : null}
                          </div>
                          <select
                            aria-label="选择目标 Provider"
                            value={selectedCandidate?.provider.instanceId ?? ""}
                            onChange={(e) => {
                              setSelectedInstanceId(e.target.value);
                              setError(null);
                            }}
                            disabled={submitting}
                            className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
                          >
                            {candidates.map((candidate) => (
                              <option
                                key={candidate.provider.instanceId}
                                value={candidate.provider.instanceId}
                              >
                                {candidate.displayName} ({candidate.quota.label})
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="block space-y-1">
                          <span className="block text-xs font-medium text-muted-foreground">
                            模型
                          </span>
                          <select
                            aria-label="选择目标模型"
                            value={activeModelSlug}
                            onChange={(e) => setSelectedModelSlug(e.target.value)}
                            disabled={submitting || availableModels.length === 0}
                            className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:border-ring"
                          >
                            {availableModels.length > 0 ? (
                              <LunaNativeModelOptionList
                                groups={resolvedModels.groups}
                                hasSubProviders={resolvedModels.hasSubProviders}
                              />
                            ) : (
                              <option value="">暂无已开启模型</option>
                            )}
                          </select>
                        </label>
                      </div>

                      {selectedModelQuota?.status === "exhausted" ? (
                        <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                          <AlertCircleIcon
                            aria-hidden="true"
                            className="mt-0.5 size-3.5 shrink-0"
                          />
                          <span>
                            当前账号缓存配额已耗尽，已拦截自动委派。
                            {healthyAlternatives.length > 0
                              ? `建议手动改选：${healthyAlternatives
                                  .slice(0, 2)
                                  .map((c) => c.displayName)
                                  .join("、")}。`
                              : "请先切换其他有额度账号或等待重置。"}
                          </span>
                        </div>
                      ) : null}

                      <div className="space-y-1.5">
                        <span className="block text-xs font-medium text-muted-foreground">
                          Bot 分工角色
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {DELEGATION_ROLES.map((item) => (
                            <button
                              key={item.value}
                              type="button"
                              onClick={() => setRole(item.value)}
                              disabled={submitting}
                              className={cn(
                                "cursor-pointer rounded-md border px-2.5 py-1 text-xs transition-colors",
                                role === item.value
                                  ? "border-primary bg-primary/10 font-medium text-foreground"
                                  : "border-border/70 bg-card text-muted-foreground hover:border-border hover:text-foreground",
                              )}
                            >
                              {item.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <label className="block space-y-1">
                        <span className="block text-xs font-medium text-muted-foreground">
                          任务标题（可选）
                        </span>
                        <input
                          type="text"
                          value={title}
                          onChange={(e) => setTitle(e.target.value)}
                          disabled={submitting}
                          placeholder="例如：只读审查缓存并发"
                          className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
                        />
                      </label>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor="luna-delegation-goal"
                            className="text-xs font-medium text-muted-foreground"
                          >
                            委派目标与指令
                          </label>
                          {draftPromptAvailable ? (
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={submitting}
                              onClick={handleFillDraft}
                            >
                              带入当前草稿
                            </Button>
                          ) : null}
                        </div>
                        <textarea
                          id="luna-delegation-goal"
                          rows={3}
                          value={goal}
                          onChange={(e) => setGoal(e.target.value)}
                          disabled={submitting}
                          placeholder="明确描述子代理需要完成的任务、范围与预期结论..."
                          className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-xs text-foreground outline-none focus-visible:border-ring"
                        />
                      </div>

                      <label className="block space-y-1">
                        <span className="block text-xs font-medium text-muted-foreground">
                          补充上下文（可选）
                        </span>
                        <textarea
                          rows={2}
                          value={extraContext}
                          onChange={(e) => setExtraContext(e.target.value)}
                          disabled={submitting}
                          placeholder="粘贴相关文件路径、限制条件或背景说明..."
                          className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-xs text-foreground outline-none focus-visible:border-ring"
                        />
                      </label>

                      {props.offersWorktree && accessMode !== "read-only" ? (
                        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground/85">
                          <input
                            type="checkbox"
                            checked={inWorktree}
                            onChange={(e) => setInWorktree(e.target.checked)}
                            disabled={submitting}
                            className="size-3.5 accent-primary"
                          />
                          <span>在独立 Git Worktree 中隔离执行（避免污染当前工作区）</span>
                        </label>
                      ) : null}
                    </>
                  )}

                  {error ? (
                    <p className="text-xs text-destructive-foreground" role="alert">
                      {error}
                    </p>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-3" data-luna-delegation-panel="squad">
                  {squads.length === 0 ? (
                    <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border p-5 text-center">
                      <UsersIcon className="size-5 text-muted-foreground" />
                      <div className="space-y-1">
                        <p className="text-xs font-medium text-foreground">还没有保存团队配置</p>
                        <p className="text-2xs text-muted-foreground">
                          先前往「智能体 → 团队」组合一名只读队长和专业协作成员。
                        </p>
                      </div>
                      <Link
                        to="/agents"
                        search={{ tab: "squads", env: props.environmentId }}
                        onClick={() => props.onOpenChange(false)}
                        className="inline-flex h-8 items-center rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground hover:bg-accent"
                      >
                        去创建团队 →
                      </Link>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {squads.map((squad) => {
                        const topology = summarizeSquadTopology(squad);
                        return (
                          <div
                            key={squad.id}
                            className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-card/65 px-3.5 py-2.5"
                          >
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <p className="truncate text-xs font-semibold text-foreground">
                                  {squad.name}
                                </p>
                                {squad.captainModel ? (
                                  <Badge size="sm" variant="secondary">
                                    队长 · {squad.captainModel}
                                  </Badge>
                                ) : null}
                              </div>
                              <p className="truncate text-2xs text-muted-foreground">
                                {topology.summary}
                              </p>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={convertingSquadId === squad.id || !canCreateTask}
                                data-luna-squad-to-task={squad.id}
                                onClick={() => void convertSquadToTask(squad)}
                              >
                                <KanbanSquareIcon className="size-3" />
                                <span>转为看板任务</span>
                              </Button>
                              <Button size="xs" onClick={() => setLaunchingSquad(squad)}>
                                <PlayIcon className="size-3" />
                                <span>启动协作</span>
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </DialogPanel>

          <DialogFooter className="flex-wrap items-center sm:justify-between">
            <button
              type="button"
              data-luna-delegation-workflows-link="true"
              onClick={() => {
                props.onOpenChange(false);
                void navigate({
                  to: "/workflows",
                  search: { env: props.environmentId },
                });
              }}
              className="cursor-pointer text-xs text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline sm:mr-auto"
            >
              需要自动化流水线？前往工作流 →
            </button>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                disabled={submitting}
                onClick={() => props.onOpenChange(false)}
              >
                取消
              </Button>
              {tab === "single" ? (
                <Button
                  disabled={
                    submitting ||
                    !props.canDelegateOnThread ||
                    !canDelegatePermission ||
                    !selectedCandidate ||
                    !activeModelSlug ||
                    !goal.trim() ||
                    selectedModelQuota?.status === "exhausted"
                  }
                  onClick={() => void submitSingleDelegation()}
                  data-luna-submit-delegation="true"
                >
                  <SendIcon aria-hidden="true" />
                  <span>{submitting ? "派发中..." : "立即委派"}</span>
                </Button>
              ) : null}
            </div>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      {launchingSquad ? (
        <LunaSquadLaunchDialog
          key={launchingSquad.id}
          open={launchingSquad !== null}
          onOpenChange={(next) => {
            if (!next) {
              setLaunchingSquad(null);
              props.onOpenChange(false);
            }
          }}
          environmentId={props.environmentId}
          squad={launchingSquad}
          agents={savedAgents}
          defaultGoal={props.getDraftPrompt?.().trim() ?? ""}
        />
      ) : null}
    </>
  );
}
