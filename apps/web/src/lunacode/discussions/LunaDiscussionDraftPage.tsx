import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { TrimmedNonEmptyString, type ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  LunaDiscussionCreateFormat,
  LunaDiscussionRequirementPreset,
  LunaDiscussionRequirements,
} from "@t3tools/contracts/lunaDiscussions";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import {
  estimateDiscussionTurns,
  LUNA_DISCUSSION_PRESET_TEMPLATES,
} from "@t3tools/shared/lunaDiscussion";
import { useNavigate } from "@tanstack/react-router";
import {
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CornerDownLeftIcon,
  FolderIcon,
  PlusIcon,
  ShieldCheckIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { useNavigateToMainApp } from "../../components/sidebar/mainAppLocation";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../components/ui/collapsible";
import { Input } from "../../components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { SidebarInset } from "../../components/ui/sidebar";
import { Textarea } from "../../components/ui/textarea";
import { toastManager } from "../../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildDelegationProviderCandidates } from "../lunaDelegationDialog.logic";
import {
  findLunaModelOption,
  formatLunaModelDisplayLabel,
  resolveLunaProviderModels,
  resolveLunaVisibleDefaultModelSlug,
  useLunaMergedSettings,
} from "../lunaModelOptions";
import { LunaBaseUiModelSelectItems } from "../LunaModelSelectItems";
import {
  activeRequirementPresetKey,
  buildDefaultDraftMembers,
  buildNextAddedMember,
  DISCUSSION_PRESET_DISPLAY_LABELS,
  disambiguateMemberLabel,
  summarizeDiscussionSettings,
} from "./lunaDiscussionDraft.logic";
import {
  type LunaDiscussionDraftMember,
  useLunaDiscussionDraftStore,
} from "./lunaDiscussionDraftStore";
import { LunaDraftModeSwitch } from "./LunaDraftModeSwitch";

const FORMAT_LABELS: Record<LunaDiscussionCreateFormat, string> = {
  auto: "自动",
  roundtable: "圆桌讨论",
  review: "代码审查",
  research: "并行调研",
};

const FORMAT_RECOMMENDED_LABELS: Record<string, string> = {
  roundtable: "圆桌讨论",
  review: "代码审查",
  research: "并行调研",
};

const FORMAT_OPTIONS: ReadonlyArray<{
  readonly id: LunaDiscussionCreateFormat;
  readonly title: string;
  readonly hint: string;
}> = [
  { id: "auto", title: "自动", hint: "根据议题关键词智能匹配流程" },
  { id: "roundtable", title: "圆桌讨论", hint: "独立作答 → 互相回应 → 主持人总结" },
  { id: "review", title: "代码审查", hint: "独立巡检 → 交叉复核 → 主持人裁决" },
  { id: "research", title: "并行调研", hint: "主持人拆解 → 并行调研 → 主持人汇总" },
];

const PRESET_ORDER: ReadonlyArray<LunaDiscussionRequirementPreset> = [
  "concise",
  "consensus",
  "critique",
  "debate",
  "brainstorm",
];

const DEFAULT_INSTANCE_SENTINEL = "__default__";
const NO_PRESET_SENTINEL = "__none__";
const DEFAULT_MODEL_SENTINEL = "__default_model__";

export function LunaDiscussionDraftPage() {
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const environmentId = usePrimaryEnvironmentId();
  const settings = useLunaMergedSettings(environmentId);
  const [renderNowMs] = useState(() => Date.now());

  const agentsQuery = useEnvironmentQuery(
    environmentId ? serverEnvironment.lunaAgents({ environmentId, input: {} }) : null,
  );
  const providers =
    useAtomValue(
      environmentId
        ? serverEnvironment.providersValueAtom(environmentId)
        : serverEnvironment.providersValueAtom("local" as never),
    ) ?? EMPTY_SERVER_PROVIDERS;
  const projects = useProjects().filter(
    (p) => (!environmentId || p.environmentId === environmentId) && p.archivedAt == null,
  );

  const canCreate = useAtomValue(
    environmentId
      ? serverEnvironment.createLunaDiscussion.permissionAtom(environmentId)
      : serverEnvironment.createLunaDiscussion.permissionAtom("local" as never),
  );
  const createDiscussion = useAtomCommand(serverEnvironment.createLunaDiscussion, {
    label: "create luna discussion",
    reportFailure: false,
  });

  const topic = useLunaDiscussionDraftStore((s) => s.topic);
  const projectId = useLunaDiscussionDraftStore((s) => s.projectId);
  const format = useLunaDiscussionDraftStore((s) => s.format);
  const maxRounds = useLunaDiscussionDraftStore((s) => s.maxRounds);
  const hostMemberId = useLunaDiscussionDraftStore((s) => s.hostMemberId);
  const requirements = useLunaDiscussionDraftStore((s) => s.requirements);
  const storedMembers = useLunaDiscussionDraftStore((s) => s.members);
  const setTopic = useLunaDiscussionDraftStore((s) => s.setTopic);
  const setProjectId = useLunaDiscussionDraftStore((s) => s.setProjectId);
  const setFormat = useLunaDiscussionDraftStore((s) => s.setFormat);
  const setMaxRounds = useLunaDiscussionDraftStore((s) => s.setMaxRounds);
  const setHostMemberId = useLunaDiscussionDraftStore((s) => s.setHostMemberId);
  const setRequirements = useLunaDiscussionDraftStore((s) => s.setRequirements);
  const setMembers = useLunaDiscussionDraftStore((s) => s.setMembers);
  const resetDraft = useLunaDiscussionDraftStore((s) => s.resetDraft);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const agents = agentsQuery.data?.agents ?? [];
  const hasAgentPresets = agents.length > 0;
  const candidates = buildDelegationProviderCandidates(providers, renderNowMs, null);
  const candidateById = new Map(candidates.map((c) => [c.provider.instanceId, c]));
  const selectableProviders: ReadonlyArray<ServerProvider> =
    candidates.length > 0
      ? candidates.map((c) => c.provider)
      : providers.filter((p) => p.enabled && p.installed && isProviderAvailable(p));

  const effectiveMembers = storedMembers ?? buildDefaultDraftMembers(candidates);
  const effectiveHostMemberId = effectiveMembers.some((m) => m.id === hostMemberId)
    ? hostMemberId
    : (effectiveMembers[0]?.id ?? "");

  const selectedProject = projects.find((p) => p.id === projectId) ?? null;
  const estimate = estimateDiscussionTurns({
    format,
    topic,
    memberCount: effectiveMembers.length,
    maxRounds,
  });
  const settingsSummary = summarizeDiscussionSettings(maxRounds, requirements);
  const presetKey = activeRequirementPresetKey(requirements);
  const presetDisplayLabel =
    presetKey === "none"
      ? "不加额外要求"
      : presetKey === "custom"
        ? "自定义要求"
        : DISCUSSION_PRESET_DISPLAY_LABELS[presetKey];

  const addMemberRow = () => {
    if (effectiveMembers.length >= 5) return;
    setMembers([...effectiveMembers, buildNextAddedMember(effectiveMembers, candidates)]);
  };

  const removeMemberRow = (id: string) => {
    if (effectiveMembers.length <= 2) return;
    const nextMembers = effectiveMembers.filter((m) => m.id !== id);
    setMembers(nextMembers);
    if (effectiveHostMemberId === id && nextMembers[0]) {
      setHostMemberId(nextMembers[0].id);
    }
  };

  const updateMemberRow = (id: string, patch: Partial<LunaDiscussionDraftMember>) => {
    setMembers(effectiveMembers.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  };

  const handleSubmit = async () => {
    if (!environmentId || !canCreate || !topic.trim() || effectiveMembers.length < 2 || submitting)
      return;
    if (effectiveMembers.some((m) => !m.label.trim())) {
      toastManager.add({ type: "error", title: "请填写每位参与成员的名称" });
      return;
    }

    const cleanedRequirements: LunaDiscussionRequirements = {
      presets: requirements.presets,
      ...(requirements.custom !== undefined ? { custom: requirements.custom } : {}),
      ...(requirements.debateStances && Object.keys(requirements.debateStances).length > 0
        ? { debateStances: requirements.debateStances }
        : {}),
      ...(requirements.anonymousPeerReview ? { anonymousPeerReview: true } : {}),
    };

    setSubmitting(true);
    const res = await createDiscussion({
      environmentId,
      input: {
        topic: TrimmedNonEmptyString.make(topic.trim()),
        format,
        maxRounds,
        ...(effectiveHostMemberId
          ? { hostMemberId: TrimmedNonEmptyString.make(effectiveHostMemberId) }
          : {}),
        ...(projectId ? { projectId: projectId as ProjectId } : {}),
        requirements: cleanedRequirements,
        members: effectiveMembers.map((m) => ({
          id: TrimmedNonEmptyString.make(m.id),
          label: TrimmedNonEmptyString.make(m.label.trim()),
          ...(m.stance.trim() ? { stance: m.stance.trim() } : {}),
          ...(m.agentPresetId ? { agentPresetId: m.agentPresetId } : {}),
          ...(m.providerInstanceId
            ? { providerInstanceId: TrimmedNonEmptyString.make(m.providerInstanceId) }
            : {}),
          ...(m.model ? { model: TrimmedNonEmptyString.make(m.model) } : {}),
        })),
      },
    });
    setSubmitting(false);

    if (res._tag === "Failure") {
      if (!isAtomCommandInterrupted(res)) {
        toastManager.add({ type: "error", title: String(squashAtomCommandFailure(res)) });
      }
      return;
    }

    const createdId = res.value.discussion.id;
    resetDraft();
    void navigate({
      to: "/discussions/$discussionId",
      params: { discussionId: createdId },
    });
  };

  const rosterGridColumnsClass = hasAgentPresets
    ? "md:grid-cols-[1.5rem_minmax(7rem,1fr)_minmax(6.25rem,0.85fr)_minmax(8rem,1.1fr)_minmax(6rem,0.85fr)_minmax(8rem,1.05fr)_auto]"
    : "md:grid-cols-[1.5rem_minmax(7.5rem,1fr)_minmax(8.5rem,1.15fr)_minmax(6.5rem,0.9fr)_minmax(8.5rem,1.1fr)_auto]";

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div
        data-luna-discussion-draft-page="true"
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      >
        <WorkspacePageHeader electron={isElectron} className="justify-between">
          <span className="truncate text-sm font-medium text-foreground">新群聊</span>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="关闭新群聊"
            data-luna-discussion-close="true"
            onClick={() => void navigateToMainApp()}
          >
            <XIcon aria-hidden="true" />
          </Button>
        </WorkspacePageHeader>

        {/* Scrollable top/middle workspace */}
        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-6">
          <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">
            <div className="flex flex-col items-center gap-3">
              <LunaDraftModeSwitch
                mode="discussion"
                activeProjectId={projectId ? (projectId as ProjectId) : null}
              />

              <div className="flex flex-wrap items-center justify-center gap-1.5 text-xs text-muted-foreground">
                <span>讨论方式</span>
                <Select
                  value={format}
                  onValueChange={(next) => {
                    if (
                      next === "auto" ||
                      next === "roundtable" ||
                      next === "review" ||
                      next === "research"
                    ) {
                      setFormat(next);
                    }
                  }}
                >
                  <SelectTrigger
                    variant="ghost"
                    size="compact"
                    className="w-auto min-w-0 shrink-0"
                    data-luna-discussion-format-select="true"
                    aria-label="讨论方式"
                  >
                    <SelectValue>{FORMAT_LABELS[format]}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start" alignItemWithTrigger={false} matchTriggerWidth={false}>
                    {FORMAT_OPTIONS.map((opt) => (
                      <SelectItem key={opt.id} value={opt.id}>
                        <div className="flex flex-col py-0.5">
                          <span className="text-xs font-medium text-foreground">{opt.title}</span>
                          <span className="text-2xs text-muted-foreground">{opt.hint}</span>
                        </div>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>

                <span>
                  {estimate.flowText} · {estimate.summaryText}（不等于额度）
                </span>

                {format === "auto" && topic.trim() ? (
                  <Badge
                    size="sm"
                    variant="secondary"
                    data-luna-discussion-recommended-format={estimate.resolvedFormat}
                  >
                    <ShieldCheckIcon aria-hidden="true" />
                    <span>按「{FORMAT_RECOMMENDED_LABELS[estimate.resolvedFormat]}」启动</span>
                  </Badge>
                ) : null}
              </div>
            </div>

            {/* Table-like member roster */}
            <div className="space-y-2">
              <div
                className={cn(
                  "hidden md:grid items-center gap-2.5 px-3 text-2xs font-medium text-muted-foreground",
                  rosterGridColumnsClass,
                )}
              >
                <span />
                <span>Agent</span>
                {hasAgentPresets ? <span>角色</span> : null}
                <span>模型</span>
                <span>名字（@ 它时用）</span>
                <span>立场或角度</span>
                <span className="w-16 text-right" />
              </div>

              <div className="space-y-2" role="radiogroup" aria-label="主持人选择">
                {effectiveMembers.map((member, idx) => {
                  const selectedProvider =
                    selectableProviders.find((p) => p.instanceId === member.providerInstanceId) ??
                    providers.find((p) => p.instanceId === member.providerInstanceId) ??
                    null;
                  const providerOptions =
                    selectedProvider &&
                    !selectableProviders.some((p) => p.instanceId === selectedProvider.instanceId)
                      ? [selectedProvider, ...selectableProviders]
                      : selectableProviders;
                  const selectedPreset =
                    agents.find((agent) => agent.id === member.agentPresetId) ?? null;
                  const resolvedModels = resolveLunaProviderModels({
                    provider: selectedProvider,
                    settings,
                    selectedModelSlug: member.model,
                  });
                  const selectedModel = findLunaModelOption(resolvedModels.models, member.model);
                  const isHost = effectiveHostMemberId === member.id;
                  const otherLabels = effectiveMembers
                    .filter((m) => m.id !== member.id)
                    .map((m) => m.label);

                  return (
                    <div
                      key={member.id}
                      data-luna-discussion-member-row={member.id}
                      className={cn(
                        "grid grid-cols-1 items-center gap-2 rounded-xl border border-border/75 bg-card/70 px-3 py-2",
                        rosterGridColumnsClass,
                      )}
                    >
                      <span className="inline-flex size-6 items-center justify-center rounded-md bg-muted text-2xs font-semibold text-muted-foreground">
                        {String.fromCharCode(65 + idx)}
                      </span>

                      <Select
                        value={member.providerInstanceId || DEFAULT_INSTANCE_SENTINEL}
                        onValueChange={(next) => {
                          const nextId = next === DEFAULT_INSTANCE_SENTINEL || !next ? "" : next;
                          const nextProv = providerOptions.find((p) => p.instanceId === nextId);
                          const nextDefaultModel = nextProv
                            ? (resolveLunaVisibleDefaultModelSlug(nextProv, settings) ??
                              candidateById.get(nextProv.instanceId)?.defaultModelSlug ??
                              nextProv.models[0]?.slug ??
                              "")
                            : "";
                          const nextLabel =
                            !member.labelTouched && nextProv
                              ? disambiguateMemberLabel(
                                  nextProv.displayName ?? nextProv.instanceId,
                                  otherLabels,
                                )
                              : member.label;
                          updateMemberRow(member.id, {
                            providerInstanceId: nextId,
                            model: nextDefaultModel,
                            label: nextLabel,
                          });
                        }}
                      >
                        <SelectTrigger
                          variant="ghost"
                          size="compact"
                          className="w-full min-w-0"
                          aria-label={`成员 ${idx + 1} Agent`}
                          data-luna-discussion-member-provider={member.id}
                        >
                          <SelectValue>
                            <span className="inline-flex min-w-0 items-center gap-1.5">
                              {selectedProvider ? (
                                <ProviderInstanceIcon
                                  driverKind={selectedProvider.driver}
                                  displayName={
                                    selectedProvider.displayName ?? selectedProvider.instanceId
                                  }
                                  accentColor={selectedProvider.accentColor}
                                  acpRegistryIconUrl={selectedProvider.iconUrl}
                                  size="compact"
                                />
                              ) : (
                                <BotIcon
                                  aria-hidden="true"
                                  className="size-3.5 shrink-0 text-muted-foreground"
                                />
                              )}
                              <span className="truncate">
                                {selectedProvider
                                  ? (selectedProvider.displayName ?? selectedProvider.instanceId)
                                  : "默认实例"}
                              </span>
                            </span>
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup
                          align="start"
                          alignItemWithTrigger={false}
                          matchTriggerWidth={false}
                          className="max-h-72"
                        >
                          <SelectItem value={DEFAULT_INSTANCE_SENTINEL}>
                            默认实例（自动路由）
                          </SelectItem>
                          {providerOptions.map((provider) => {
                            const quota = candidateById.get(provider.instanceId)?.quota;
                            return (
                              <SelectItem key={provider.instanceId} value={provider.instanceId}>
                                <span className="flex min-w-0 items-center gap-2">
                                  <ProviderInstanceIcon
                                    driverKind={provider.driver}
                                    displayName={provider.displayName ?? provider.instanceId}
                                    accentColor={provider.accentColor}
                                    acpRegistryIconUrl={provider.iconUrl}
                                    size="compact"
                                  />
                                  <span className="truncate">
                                    {provider.displayName ?? provider.instanceId}
                                  </span>
                                  {quota &&
                                  (quota.status === "tight" || quota.status === "exhausted") ? (
                                    <Badge size="sm" variant={quota.badgeVariant}>
                                      {quota.label}
                                    </Badge>
                                  ) : null}
                                </span>
                              </SelectItem>
                            );
                          })}
                        </SelectPopup>
                      </Select>

                      {hasAgentPresets ? (
                        <Select
                          value={member.agentPresetId || NO_PRESET_SENTINEL}
                          onValueChange={(next) => {
                            const nextPresetId = next === NO_PRESET_SENTINEL || !next ? "" : next;
                            const preset = agents.find((a) => a.id === nextPresetId);
                            const boundProvider = preset?.providerInstanceId
                              ? providerOptions.find(
                                  (p) => p.instanceId === preset.providerInstanceId,
                                )
                              : undefined;
                            const nextLabel =
                              !member.labelTouched && preset
                                ? disambiguateMemberLabel(preset.name, otherLabels)
                                : member.label;
                            updateMemberRow(member.id, {
                              agentPresetId: nextPresetId,
                              label: nextLabel,
                              ...(boundProvider
                                ? {
                                    providerInstanceId: boundProvider.instanceId,
                                    model:
                                      preset?.model ??
                                      resolveLunaVisibleDefaultModelSlug(boundProvider, settings) ??
                                      candidateById.get(boundProvider.instanceId)
                                        ?.defaultModelSlug ??
                                      boundProvider.models[0]?.slug ??
                                      "",
                                  }
                                : {}),
                            });
                          }}
                        >
                          <SelectTrigger
                            variant="ghost"
                            size="compact"
                            className="w-full min-w-0"
                            aria-label={`成员 ${idx + 1} 角色预设`}
                          >
                            <SelectValue>{selectedPreset?.name ?? "自由角色"}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup
                            align="start"
                            alignItemWithTrigger={false}
                            matchTriggerWidth={false}
                            className="max-h-72"
                          >
                            <SelectItem value={NO_PRESET_SENTINEL}>自由角色（无预设）</SelectItem>
                            {agents.map((agent) => (
                              <SelectItem key={agent.id} value={agent.id}>
                                {agent.name}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      ) : null}

                      <Select
                        disabled={!selectedProvider}
                        value={member.model || DEFAULT_MODEL_SENTINEL}
                        onValueChange={(next) => {
                          const nextModel = next === DEFAULT_MODEL_SENTINEL || !next ? "" : next;
                          updateMemberRow(member.id, { model: nextModel });
                        }}
                      >
                        <SelectTrigger
                          variant="ghost"
                          size="compact"
                          className="w-full min-w-0"
                          aria-label={`成员 ${idx + 1} 模型`}
                          data-luna-discussion-member-model={member.id}
                        >
                          <SelectValue>
                            <span className="truncate font-mono">
                              {selectedModel
                                ? formatLunaModelDisplayLabel(selectedModel)
                                : member.model || "默认模型"}
                            </span>
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup
                          align="start"
                          alignItemWithTrigger={false}
                          matchTriggerWidth={false}
                          className="max-h-72 min-w-60"
                        >
                          <SelectItem value={DEFAULT_MODEL_SENTINEL}>默认模型</SelectItem>
                          <LunaBaseUiModelSelectItems
                            groups={resolvedModels.groups}
                            hasSubProviders={resolvedModels.hasSubProviders}
                          />
                        </SelectPopup>
                      </Select>

                      <Input
                        size="compact"
                        className="w-full min-w-0"
                        aria-label={`成员 ${idx + 1} 名称`}
                        value={member.label}
                        onChange={(e) =>
                          updateMemberRow(member.id, {
                            label: e.target.value,
                            labelTouched: true,
                          })
                        }
                        placeholder="成员名称"
                      />

                      <Input
                        size="compact"
                        className="w-full min-w-0"
                        data-luna-discussion-stance={member.id}
                        aria-label={`成员 ${idx + 1} 立场或角度`}
                        value={member.stance}
                        onChange={(e) => updateMemberRow(member.id, { stance: e.target.value })}
                        placeholder={
                          idx === 0 ? "可不填，如：支持方案 A" : "可不填，如：反方 / 挑刺"
                        }
                      />

                      <div className="flex shrink-0 items-center justify-end gap-1.5">
                        <button
                          type="button"
                          role="radio"
                          aria-checked={isHost}
                          data-luna-discussion-host={member.id}
                          onClick={() => setHostMemberId(member.id)}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-xs transition-colors",
                            isHost
                              ? "font-medium text-foreground"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <span
                            aria-hidden="true"
                            className={cn(
                              "inline-flex size-3.5 items-center justify-center rounded-full border transition-colors",
                              isHost
                                ? "border-primary bg-primary/15"
                                : "border-input bg-background",
                            )}
                          >
                            {isHost ? <span className="size-1.5 rounded-full bg-primary" /> : null}
                          </span>
                          <span>主持</span>
                        </button>

                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={`移除成员 ${member.label}`}
                          disabled={effectiveMembers.length <= 2}
                          onClick={() => removeMemberRow(member.id)}
                        >
                          <XIcon aria-hidden="true" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={effectiveMembers.length >= 5}
                  onClick={addMemberRow}
                  data-luna-discussion-add-member="true"
                >
                  <PlusIcon aria-hidden="true" />
                  <span>添加成员</span>
                </Button>
              </div>
            </div>

            {/* Collapsible discussion settings */}
            <Collapsible open={settingsOpen} onOpenChange={setSettingsOpen}>
              <CollapsibleTrigger
                data-luna-discussion-settings-toggle="true"
                className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                {settingsOpen ? (
                  <ChevronDownIcon aria-hidden="true" className="size-3.5" />
                ) : (
                  <ChevronRightIcon aria-hidden="true" className="size-3.5" />
                )}
                <span>讨论设置：{settingsSummary}</span>
              </CollapsibleTrigger>

              <CollapsiblePanel>
                <div className="mt-2.5 space-y-3 rounded-xl border border-border/60 bg-muted/25 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="luna-disc-requirements-text"
                      className="text-xs font-medium text-foreground"
                    >
                      讨论要求（可选）
                    </label>

                    <Select
                      value={presetKey}
                      onValueChange={(next) => {
                        if (next === "none") {
                          setRequirements({
                            ...requirements,
                            presets: [],
                            custom: "",
                          });
                          return;
                        }
                        if (
                          next === "concise" ||
                          next === "consensus" ||
                          next === "critique" ||
                          next === "debate" ||
                          next === "brainstorm"
                        ) {
                          setRequirements({
                            ...requirements,
                            presets: [next],
                            custom: LUNA_DISCUSSION_PRESET_TEMPLATES[next],
                          });
                        }
                      }}
                    >
                      <SelectTrigger
                        size="compact"
                        variant="default"
                        className="w-auto min-w-32 shrink-0"
                        data-luna-discussion-preset-select="true"
                        aria-label="讨论要求预设"
                      >
                        <SelectValue>{presetDisplayLabel}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup
                        align="end"
                        alignItemWithTrigger={false}
                        matchTriggerWidth={false}
                      >
                        {PRESET_ORDER.map((id) => (
                          <SelectItem key={id} value={id}>
                            {DISCUSSION_PRESET_DISPLAY_LABELS[id]}
                          </SelectItem>
                        ))}
                        <SelectItem value="none">不加额外要求</SelectItem>
                      </SelectPopup>
                    </Select>
                  </div>

                  <Textarea
                    id="luna-disc-requirements-text"
                    size="sm"
                    rows={3}
                    data-luna-discussion-requirements-input="true"
                    value={requirements.custom ?? ""}
                    onChange={(e) =>
                      setRequirements({
                        ...requirements,
                        presets: [],
                        custom: e.target.value,
                      })
                    }
                    placeholder="输入所有成员需遵守的讨论规则（可选）..."
                  />

                  <p className="text-2xs text-muted-foreground">
                    应用于所有成员、每轮发言和主持人总结。清空后不加额外要求；选择预设会替换当前内容。
                  </p>

                  <div className="flex flex-wrap items-center gap-5 pt-0.5 text-xs">
                    <div className="flex items-center gap-1.5">
                      <span className="text-muted-foreground">最多</span>
                      <Select
                        value={String(maxRounds)}
                        onValueChange={(next) => {
                          if (next) setMaxRounds(Number(next));
                        }}
                      >
                        <SelectTrigger
                          variant="ghost"
                          size="compact"
                          className="w-auto min-w-0 shrink-0"
                          aria-label="轮次上限"
                        >
                          <SelectValue>{maxRounds} 轮</SelectValue>
                        </SelectTrigger>
                        <SelectPopup
                          align="start"
                          alignItemWithTrigger={false}
                          matchTriggerWidth={false}
                        >
                          {[1, 2, 3, 4, 5, 6].map((n) => (
                            <SelectItem key={n} value={String(n)}>
                              {n} 轮
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                      <span className="text-2xs text-muted-foreground">
                        (到达上限后自动由主持人总结)
                      </span>
                    </div>

                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                            <Checkbox
                              data-luna-discussion-anonymous="true"
                              checked={Boolean(requirements.anonymousPeerReview)}
                              onCheckedChange={(checked) =>
                                setRequirements({
                                  ...requirements,
                                  anonymousPeerReview: Boolean(checked),
                                })
                              }
                            />
                            <span>匿名互评</span>
                          </label>
                        }
                      />
                      <TooltipPopup>
                        互相回应时将其他成员身份与模型名称匿名化为「成员 A / B / …」
                      </TooltipPopup>
                    </Tooltip>
                  </div>
                </div>
              </CollapsiblePanel>
            </Collapsible>
          </div>
        </div>

        {/* Bottom pinned composer */}
        <footer className="shrink-0 px-6 pt-2 pb-5">
          <div className="mx-auto w-full max-w-4xl space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Popover open={projectMenuOpen} onOpenChange={setProjectMenuOpen}>
                <PopoverTrigger
                  render={
                    <Button size="xs" variant="outline" data-luna-discussion-project-trigger="true">
                      {selectedProject ? (
                        <>
                          <FolderIcon aria-hidden="true" />
                          <span>{selectedProject.title}</span>
                        </>
                      ) : (
                        <>
                          <PlusIcon aria-hidden="true" />
                          <span>添加项目</span>
                        </>
                      )}
                    </Button>
                  }
                />
                <PopoverPopup padding="compact" width="sm" align="start" side="top">
                  <div className="max-h-60 space-y-0.5 overflow-y-auto">
                    <button
                      type="button"
                      data-luna-discussion-project-option="__none__"
                      onClick={() => {
                        setProjectId("");
                        setProjectMenuOpen(false);
                      }}
                      className={cn(
                        "flex w-full cursor-pointer items-center rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                        !projectId
                          ? "bg-accent font-medium text-foreground"
                          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                      )}
                    >
                      无项目（临时工作区）
                    </button>
                    {projects.map((project) => (
                      <button
                        key={project.id}
                        type="button"
                        data-luna-discussion-project-option={project.id}
                        onClick={() => {
                          setProjectId(project.id);
                          setProjectMenuOpen(false);
                        }}
                        className={cn(
                          "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                          projectId === project.id
                            ? "bg-accent font-medium text-foreground"
                            : "text-foreground/85 hover:bg-accent/60 hover:text-foreground",
                        )}
                      >
                        <FolderIcon
                          aria-hidden="true"
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                        <span className="truncate">{project.title}</span>
                      </button>
                    ))}
                  </div>
                </PopoverPopup>
              </Popover>

              {selectedProject ? (
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label="清除已选项目"
                  onClick={() => setProjectId("")}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              ) : null}
            </div>

            <div className="rounded-2xl border border-input bg-card shadow-xs transition-colors focus-within:border-ring">
              <textarea
                id="luna-disc-topic"
                rows={3}
                data-luna-discussion-topic="true"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSubmit();
                  }
                }}
                placeholder="要讨论什么？写清楚问题和背景，例如：本仓库的状态层要不要拆成两层？各自的利弊是什么？"
                className="w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-sm text-foreground outline-none placeholder:text-placeholder"
              />

              <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-1 pb-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Badge size="sm" variant="secondary">
                          <ShieldCheckIcon aria-hidden="true" />
                          <span>成员只读</span>
                        </Badge>
                      }
                    />
                    <TooltipPopup>
                      所有讨论成员运行在严格只读后台线程（不改动工作区，不刷屏侧栏）
                    </TooltipPopup>
                  </Tooltip>

                  <Button
                    size="xs"
                    variant="ghost-muted"
                    onClick={() => setSettingsOpen((prev) => !prev)}
                  >
                    {maxRounds} 轮
                  </Button>

                  {requirements.anonymousPeerReview ? (
                    <Badge size="sm" variant="outline">
                      匿名互评
                    </Badge>
                  ) : null}
                </div>

                <Button
                  size="sm"
                  disabled={
                    submitting || !canCreate || !topic.trim() || effectiveMembers.length < 2
                  }
                  onClick={() => void handleSubmit()}
                  data-luna-create-discussion="true"
                >
                  <span>{submitting ? "启动中..." : "开始讨论"}</span>
                  <CornerDownLeftIcon aria-hidden="true" />
                </Button>
              </div>
            </div>
          </div>
        </footer>
      </div>
    </SidebarInset>
  );
}
