import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  type LunaAgentAccessMode,
  type LunaAgentIsolation,
  type LunaAgentPreset,
  LunaAgentPresetId,
  type LunaDelegationRole,
  type LunaSquad,
  type LunaSquadMember,
  type LunaSquadUpsertInput,
} from "@t3tools/contracts/lunaAgents";
import { slugifyAgentId } from "@t3tools/shared/lunaAgentMarkdown";
import {
  createDefaultSquadSeed,
  DEFAULT_CAPTAIN_LABEL,
  DEFAULT_CAPTAIN_ROLE_SUMMARY,
  LUNA_SQUAD_TEMPLATES,
  MAX_SQUAD_TOTAL_MEMBERS,
  MIN_SQUAD_TOTAL_MEMBERS,
  promoteMemberToCaptain,
  type SquadTemplateProviderHint,
  validateSquadDraft,
} from "@t3tools/shared/lunaSquadTemplates";
import {
  ArrowLeftIcon,
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CrownIcon,
  LockIcon,
  MessageSquarePlusIcon,
  PlusIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { cn } from "~/lib/utils";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { DELEGATION_ROLES, buildDelegationProviderCandidates } from "../lunaDelegationDialog.logic";
import {
  findLunaModelOption,
  formatLunaModelDisplayLabel,
  resolveLunaProviderModels,
  resolveLunaVisibleDefaultModelSlug,
  useLunaMergedSettings,
} from "../lunaModelOptions";
import { LunaNativeModelOptionList } from "../LunaModelSelectItems";

const CREATE_SQUAD_SESSION_PROMPT =
  "请结合当前项目情况，帮我设计一个多智能体开发团队方案，明确「只读队长 + 开发/测试成员 + 只读审查成员」的名称、职责、模型分配与队长协调指令：\n";

export function LunaSquadInlineEditor({
  environmentId,
  initialValue,
  agents,
  isEditing = false,
  onCancel,
  onSaved,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialValue?: LunaSquadUpsertInput | undefined;
  readonly agents: ReadonlyArray<LunaAgentPreset>;
  readonly isEditing?: boolean | undefined;
  readonly onCancel: () => void;
  readonly onSaved: (squad: LunaSquad) => void;
}) {
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const settings = useLunaMergedSettings(environmentId);
  const [renderNowMs] = useState(() => Date.now());
  const candidates = buildDelegationProviderCandidates(providers, renderNowMs, null);
  const templateHints: ReadonlyArray<SquadTemplateProviderHint> = candidates.map((c) => ({
    instanceId: c.provider.instanceId,
    driverKind: c.provider.driver,
    defaultModelSlug:
      resolveLunaVisibleDefaultModelSlug(c.provider, settings) ?? c.defaultModelSlug,
  }));

  const [draft, setDraft] = useState<LunaSquadUpsertInput>(
    () => initialValue ?? createDefaultSquadSeed({ providers: templateHints }),
  );
  const [idTouched, setIdTouched] = useState(() => Boolean(isEditing && initialValue?.id));
  const [showAdvancedId, setShowAdvancedId] = useState(false);
  const [captainExpanded, setCaptainExpanded] = useState(false);
  const [expandedMemberIds, setExpandedMemberIds] = useState<ReadonlySet<string>>(() => new Set());
  const [activeTemplateId, setActiveTemplateId] = useState<string | null>(
    isEditing || initialValue ? null : "standard-dev",
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSave = useAtomValue(serverEnvironment.saveLunaSquad.permissionAtom(environmentId));
  const saveSquad = useAtomCommand(serverEnvironment.saveLunaSquad, {
    label: "save luna squad",
    reportFailure: false,
  });
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();

  const toggleMemberExpanded = (memberId: string) => {
    setExpandedMemberIds((prev) => {
      const next = new Set(prev);
      if (next.has(memberId)) next.delete(memberId);
      else next.add(memberId);
      return next;
    });
  };

  const applyTemplate = (templateId: string) => {
    const tpl = LUNA_SQUAD_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) return;
    const seeded = tpl.buildSeed(templateHints);
    setDraft(seeded);
    setActiveTemplateId(templateId);
    setIdTouched(false);
    setError(null);
  };

  const handleOpenNewSession = () => {
    if (defaultProjectRef) {
      void handleNewThread(defaultProjectRef, { prompt: CREATE_SQUAD_SESSION_PROMPT });
      return;
    }
    toastManager.add({
      type: "info",
      title: "请先在侧栏添加一个项目",
      description: "绑定项目后即可直接发起会话让 Agent 协助创建团队。",
    });
  };

  const updateMember = (index: number, patch: Partial<LunaSquadMember>) => {
    setDraft((prev) => ({
      ...prev,
      members: prev.members.map((member, i) => (i === index ? { ...member, ...patch } : member)),
    }));
  };

  const applyPresetToMember = (index: number, presetId: string) => {
    const preset = agents.find((a) => a.id === presetId);
    setDraft((prev) => ({
      ...prev,
      members: prev.members.map((member, i) => {
        if (i !== index) return member;
        if (!preset) {
          const { agentPresetId: _removed, ...rest } = member;
          return rest;
        }
        return {
          ...member,
          agentPresetId: preset.id,
          label: TrimmedNonEmptyString.make(preset.name),
          accessMode: preset.accessMode,
          delegationRole: preset.delegationRole,
          ...(preset.providerInstanceId ? { providerInstanceId: preset.providerInstanceId } : {}),
          ...(preset.model ? { model: preset.model } : {}),
          isolation: preset.isolation ?? (preset.accessMode === "develop" ? "worktree" : "shared"),
          ...(preset.description.trim() ? { instructions: preset.description.trim() } : {}),
        };
      }),
    }));
  };

  const addMember = () => {
    if (1 + draft.members.length >= MAX_SQUAD_TOTAL_MEMBERS) return;
    const firstCandidate = candidates[0];
    const nextIndex = draft.members.length + 1;
    let seq = nextIndex;
    while (draft.members.some((m) => m.id === `member-${seq}`)) {
      seq += 1;
    }
    const newId = `member-${seq}`;
    const hasDevelop = draft.members.some((m) => m.accessMode === "develop");
    const newMember: LunaSquadMember = {
      id: TrimmedNonEmptyString.make(newId),
      label: TrimmedNonEmptyString.make(hasDevelop ? `审查 ${nextIndex}` : `开发 ${nextIndex}`),
      accessMode: hasDevelop ? "read-only" : "develop",
      delegationRole: hasDevelop ? "review" : "implementation",
      ...(firstCandidate
        ? {
            providerInstanceId: TrimmedNonEmptyString.make(firstCandidate.provider.instanceId),
            model: TrimmedNonEmptyString.make(firstCandidate.defaultModelSlug),
          }
        : {}),
      isolation: hasDevelop ? "shared" : "worktree",
      instructions: hasDevelop
        ? "检查正确性、边界情况与代码质量，反馈问题。"
        : "实现功能并运行相关检查和测试。",
    };
    setDraft((prev) => ({
      ...prev,
      members: [...prev.members, newMember],
    }));
    setExpandedMemberIds((prev) => new Set([...prev, newId]));
  };

  const removeMember = (index: number) => {
    if (1 + draft.members.length <= MIN_SQUAD_TOTAL_MEMBERS) return;
    setDraft((prev) => ({
      ...prev,
      members: prev.members.filter((_, i) => i !== index),
    }));
  };

  const handleSave = async () => {
    if (saving || !canSave) return;
    setError(null);
    const draftError = validateSquadDraft(draft);
    if (draftError) {
      setError(draftError);
      return;
    }

    const trimmedName = draft.name.trim();
    const resolvedId = isEditing
      ? draft.id
      : draft.id.trim() || slugifyAgentId(trimmedName, `squad-${Date.now()}`);
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(resolvedId)) {
      setError("团队 ID 须以英文或数字开头，仅支持字母、数字、点、下划线和连字符。");
      return;
    }

    const payload: LunaSquadUpsertInput = {
      id: LunaAgentPresetId.make(resolvedId),
      name: TrimmedNonEmptyString.make(trimmedName),
      description: draft.description.trim(),
      captainLabel: TrimmedNonEmptyString.make(draft.captainLabel?.trim() || DEFAULT_CAPTAIN_LABEL),
      captainRoleSummary: (draft.captainRoleSummary ?? DEFAULT_CAPTAIN_ROLE_SUMMARY).trim(),
      ...(draft.captainAgentPresetId ? { captainAgentPresetId: draft.captainAgentPresetId } : {}),
      ...(draft.captainProviderInstanceId?.trim()
        ? {
            captainProviderInstanceId: TrimmedNonEmptyString.make(
              draft.captainProviderInstanceId.trim(),
            ),
          }
        : {}),
      ...(draft.captainModel?.trim()
        ? { captainModel: TrimmedNonEmptyString.make(draft.captainModel.trim()) }
        : {}),
      captainInstructions: draft.captainInstructions.trim(),
      archivedAt: draft.archivedAt ?? null,
      members: draft.members.map((m, idx) => ({
        id: TrimmedNonEmptyString.make(m.id.trim() || `member-${idx + 1}`),
        label: TrimmedNonEmptyString.make(m.label.trim()),
        ...(m.agentPresetId ? { agentPresetId: m.agentPresetId } : {}),
        accessMode: m.accessMode,
        delegationRole: m.delegationRole,
        ...(m.providerInstanceId?.trim()
          ? { providerInstanceId: TrimmedNonEmptyString.make(m.providerInstanceId.trim()) }
          : {}),
        ...(m.model?.trim() ? { model: TrimmedNonEmptyString.make(m.model.trim()) } : {}),
        isolation: m.accessMode === "read-only" ? "shared" : (m.isolation ?? "worktree"),
        instructions: m.instructions.trim(),
      })),
    };

    setSaving(true);
    const result = await saveSquad({ environmentId, input: payload });
    setSaving(false);
    if (result._tag === "Failure") {
      setError(isAtomCommandInterrupted(result) ? null : String(squashAtomCommandFailure(result)));
      return;
    }
    toastManager.add({
      type: "success",
      title: isEditing ? `已保存团队「${payload.name}」` : `已创建团队「${payload.name}」`,
    });
    onSaved(result.value.squad);
  };

  const resolveProviderMeta = (instanceId?: string, modelSlug?: string) => {
    const cand = candidates.find((c) => c.provider.instanceId === instanceId) ?? null;
    const providerName = cand?.displayName ?? (instanceId || "默认实例");
    const resolvedModels = resolveLunaProviderModels({
      provider: cand?.provider,
      settings,
      selectedModelSlug: modelSlug,
    });
    const matched = findLunaModelOption(resolvedModels.models, modelSlug);
    const modelLabel = matched ? formatLunaModelDisplayLabel(matched) : modelSlug || "默认模型";
    return `${providerName} · ${modelLabel}`;
  };

  const captainProvider =
    candidates.find((c) => c.provider.instanceId === draft.captainProviderInstanceId) ?? null;
  const resolvedCaptainModels = resolveLunaProviderModels({
    provider: captainProvider?.provider,
    settings,
    selectedModelSlug: draft.captainModel,
  });
  const captainModels = resolvedCaptainModels.models;
  const canRemoveMember = 1 + draft.members.length > MIN_SQUAD_TOTAL_MEMBERS;
  const canAddMember = 1 + draft.members.length < MAX_SQUAD_TOTAL_MEMBERS;

  return (
    <div className="space-y-6" data-luna-squad-inline-editor="true">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="返回团队列表"
              onClick={onCancel}
              data-luna-squad-editor-back="true"
            >
              <ArrowLeftIcon className="size-4" />
            </Button>
            <h2 className="text-lg font-semibold text-foreground">
              {isEditing ? `编辑团队 · ${initialValue?.name ?? ""}` : "新建团队"}
            </h2>
          </div>
          <p className="text-xs text-muted-foreground">
            先按 队长 / 开发 / 审查 三名成员预填好了，改名字、换外部智能体或模型都可以。
          </p>
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span>也可以在会话中描述团队目标和成员分工，让 Agent 帮你创建团队。</span>
            <button
              type="button"
              onClick={handleOpenNewSession}
              data-luna-squad-open-chat="true"
              className="inline-flex cursor-pointer items-center gap-1 font-medium text-primary underline-offset-4 hover:underline"
            >
              <MessageSquarePlusIcon className="size-3" />
              <span>前往新建会话</span>
            </button>
          </p>
        </div>

        <Button size="icon-xs" variant="ghost" aria-label="关闭" onClick={onCancel}>
          <XIcon className="size-4" />
        </Button>
      </div>

      {/* Quick Preset Strip */}
      {!isEditing ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">快捷预设：</span>
          {LUNA_SQUAD_TEMPLATES.map((tpl) => {
            const selected = activeTemplateId === tpl.id;
            return (
              <button
                key={tpl.id}
                type="button"
                data-luna-squad-template={tpl.id}
                onClick={() => applyTemplate(tpl.id)}
                className={cn(
                  "cursor-pointer rounded-full border px-3 py-1 text-xs transition-colors",
                  selected
                    ? "border-primary bg-primary/10 font-medium text-foreground"
                    : "border-border bg-card text-muted-foreground hover:border-border/90 hover:text-foreground",
                )}
              >
                {tpl.name}
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Name & Description */}
      <div className="space-y-4">
        <label className="block space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">团队名称</span>
            {!isEditing ? (
              <button
                type="button"
                onClick={() => setShowAdvancedId((cur) => !cur)}
                className="cursor-pointer font-mono text-3xs text-muted-foreground hover:text-foreground"
              >
                {showAdvancedId ? "收起 ID" : `ID: ${draft.id || "自动生成"}`}
              </button>
            ) : null}
          </div>
          <input
            type="text"
            value={draft.name}
            data-luna-squad-field="name"
            onChange={(e) => {
              const nextName = e.target.value;
              setDraft((prev) => ({
                ...prev,
                name: nextName as typeof TrimmedNonEmptyString.Type,
                ...(!idTouched && !isEditing
                  ? { id: slugifyAgentId(nextName, "custom-squad") as LunaAgentPresetId }
                  : {}),
              }));
            }}
            placeholder="例如：网站团队"
            className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:border-ring"
          />
        </label>

        {showAdvancedId && !isEditing ? (
          <label className="block space-y-1">
            <span className="block text-xs font-medium text-muted-foreground">团队文件 ID</span>
            <input
              type="text"
              value={draft.id}
              onChange={(e) => {
                setIdTouched(true);
                setDraft((prev) => ({
                  ...prev,
                  id: e.target.value as LunaAgentPresetId,
                }));
              }}
              placeholder="custom-squad"
              className="h-8 w-full rounded-lg border border-input bg-background px-3 font-mono text-xs text-foreground outline-none focus-visible:border-ring"
            />
          </label>
        ) : null}

        <label className="block space-y-1.5">
          <span className="block text-xs font-medium text-foreground">一句话说明</span>
          <input
            type="text"
            value={draft.description}
            data-luna-squad-field="description"
            onChange={(e) => setDraft((prev) => ({ ...prev, description: e.target.value }))}
            placeholder="这个团队负责什么，显示在团队列表里"
            className="h-9 w-full rounded-lg border border-input bg-background px-3 text-xs text-foreground outline-none focus-visible:border-ring"
          />
        </label>
      </div>

      {/* Captain Card */}
      <section className="space-y-2">
        <div>
          <h3 className="text-xs font-semibold text-foreground">队长</h3>
          <p className="text-2xs text-muted-foreground">
            队长只读：拆分工作、分派给成员、汇总验证结果，自己不改代码。
          </p>
        </div>

        <div
          className="rounded-xl border border-border/80 bg-card/70"
          data-luna-squad-captain-card="true"
        >
          <button
            type="button"
            onClick={() => setCaptainExpanded((cur) => !cur)}
            className="flex w-full cursor-pointer items-start gap-2.5 px-3.5 py-3 text-left transition-colors hover:bg-muted/35"
          >
            {captainExpanded ? (
              <ChevronDownIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRightIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            )}
            <CrownIcon className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-foreground">
                  {draft.captainLabel?.trim() || DEFAULT_CAPTAIN_LABEL}
                </span>
                <Badge size="sm" variant="warning">
                  <LockIcon className="size-2.5" />
                  <span>队长·只读</span>
                </Badge>
                <span className="text-2xs text-muted-foreground">
                  {resolveProviderMeta(draft.captainProviderInstanceId, draft.captainModel)}
                </span>
              </div>
              <p className="truncate text-2xs text-muted-foreground">
                {draft.captainRoleSummary?.trim() || DEFAULT_CAPTAIN_ROLE_SUMMARY}
              </p>
            </div>
          </button>

          {captainExpanded ? (
            <div className="space-y-3 border-t border-border/60 px-4 py-3">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                <label className="block space-y-1">
                  <span className="block text-2xs text-muted-foreground">套用智能体档案</span>
                  <select
                    value={draft.captainAgentPresetId ?? ""}
                    onChange={(e) => {
                      const presetId = e.target.value;
                      const preset = agents.find((a) => a.id === presetId);
                      setDraft((prev) => ({
                        ...prev,
                        ...(presetId
                          ? { captainAgentPresetId: LunaAgentPresetId.make(presetId) }
                          : { captainAgentPresetId: undefined }),
                        ...(preset?.providerInstanceId
                          ? { captainProviderInstanceId: preset.providerInstanceId }
                          : {}),
                        ...(preset?.model ? { captainModel: preset.model } : {}),
                      }));
                    }}
                    className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
                  >
                    <option value="">不绑定档案（默认队长）</option>
                    {agents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name} ({agent.accessMode === "read-only" ? "只读" : "开发"})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="block text-2xs text-muted-foreground">队长名称</span>
                  <input
                    type="text"
                    value={draft.captainLabel ?? DEFAULT_CAPTAIN_LABEL}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        captainLabel: (e.target.value ||
                          DEFAULT_CAPTAIN_LABEL) as typeof TrimmedNonEmptyString.Type,
                      }))
                    }
                    className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="block text-2xs text-muted-foreground">Provider</span>
                  <select
                    value={draft.captainProviderInstanceId ?? ""}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      const cand = candidates.find((c) => c.provider.instanceId === nextId);
                      const nextDefaultSlug =
                        resolveLunaVisibleDefaultModelSlug(cand?.provider, settings) ??
                        cand?.defaultModelSlug;
                      setDraft((prev) => ({
                        ...prev,
                        ...(nextId
                          ? { captainProviderInstanceId: TrimmedNonEmptyString.make(nextId) }
                          : { captainProviderInstanceId: undefined }),
                        ...(nextDefaultSlug
                          ? { captainModel: TrimmedNonEmptyString.make(nextDefaultSlug) }
                          : { captainModel: undefined }),
                      }));
                    }}
                    className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
                  >
                    <option value="">自动选用健康实例</option>
                    {candidates.map((cand) => (
                      <option key={cand.provider.instanceId} value={cand.provider.instanceId}>
                        {cand.displayName} ({cand.quota.label})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="block text-2xs text-muted-foreground">模型</span>
                  {captainModels.length > 0 ? (
                    <select
                      value={draft.captainModel ?? ""}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          ...(e.target.value
                            ? { captainModel: TrimmedNonEmptyString.make(e.target.value) }
                            : { captainModel: undefined }),
                        }))
                      }
                      className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:border-ring"
                    >
                      <option value="">默认模型</option>
                      <LunaNativeModelOptionList
                        groups={resolvedCaptainModels.groups}
                        hasSubProviders={resolvedCaptainModels.hasSubProviders}
                      />
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={draft.captainModel ?? ""}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          ...(e.target.value
                            ? { captainModel: TrimmedNonEmptyString.make(e.target.value) }
                            : { captainModel: undefined }),
                        }))
                      }
                      placeholder="默认模型"
                      className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:border-ring"
                    />
                  )}
                </label>
              </div>

              <label className="block space-y-1">
                <span className="block text-2xs text-muted-foreground">职责简述</span>
                <input
                  type="text"
                  value={draft.captainRoleSummary ?? DEFAULT_CAPTAIN_ROLE_SUMMARY}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, captainRoleSummary: e.target.value }))
                  }
                  placeholder={DEFAULT_CAPTAIN_ROLE_SUMMARY}
                  className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
                />
              </label>
            </div>
          ) : null}
        </div>
      </section>

      {/* Members Section */}
      <section className="space-y-2">
        <div>
          <h3 className="text-xs font-semibold text-foreground">团队成员 {draft.members.length}</h3>
          <p className="text-2xs text-muted-foreground">
            至少一名「开发/测试」成员。开发和测试串行执行，只读分析可以并行；点一行展开设置。
          </p>
        </div>

        <div className="space-y-2">
          {draft.members.map((member, index) => {
            const expanded = expandedMemberIds.has(member.id);
            const isReadOnly = member.accessMode === "read-only";
            const memberProvider =
              candidates.find((c) => c.provider.instanceId === member.providerInstanceId) ?? null;
            const resolvedMemberModels = resolveLunaProviderModels({
              provider: memberProvider?.provider,
              settings,
              selectedModelSlug: member.model,
            });
            const memberModels = resolvedMemberModels.models;

            return (
              <div
                key={member.id}
                data-luna-squad-member-row={index}
                className="rounded-xl border border-border/80 bg-card/70"
              >
                <div className="flex items-start justify-between gap-2 px-3.5 py-2.5">
                  <button
                    type="button"
                    onClick={() => toggleMemberExpanded(member.id)}
                    data-luna-squad-member-toggle={index}
                    className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-left"
                  >
                    {expanded ? (
                      <ChevronDownIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    ) : (
                      <ChevronRightIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    )}
                    {isReadOnly ? (
                      <BotIcon className="mt-0.5 size-4 shrink-0 text-info-foreground" />
                    ) : (
                      <WrenchIcon className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-foreground">
                          {member.label}
                        </span>
                        <Badge size="sm" variant={isReadOnly ? "secondary" : "warning"}>
                          {isReadOnly ? "只读分析" : "开发/测试"}
                        </Badge>
                        <span className="text-2xs text-muted-foreground">
                          {resolveProviderMeta(member.providerInstanceId, member.model)}
                        </span>
                      </div>
                      {member.instructions.trim() ? (
                        <p className="truncate text-2xs text-muted-foreground">
                          {member.instructions}
                        </p>
                      ) : null}
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-1 pt-0.5">
                    <button
                      type="button"
                      data-luna-squad-promote-captain={index}
                      onClick={() => setDraft((prev) => promoteMemberToCaptain(prev, index))}
                      className="cursor-pointer rounded px-2 py-1 text-2xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      设为队长
                    </button>
                    <button
                      type="button"
                      disabled={!canRemoveMember}
                      data-luna-squad-remove-member={index}
                      onClick={() => removeMember(index)}
                      className="cursor-pointer rounded px-2 py-1 text-2xs text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive-foreground disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      移除
                    </button>
                  </div>
                </div>

                {expanded ? (
                  <div className="space-y-3 border-t border-border/60 px-4 py-3">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <label className="block space-y-1">
                        <span className="block text-2xs text-muted-foreground">套用智能体档案</span>
                        <select
                          value={member.agentPresetId ?? ""}
                          onChange={(e) => applyPresetToMember(index, e.target.value)}
                          className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
                        >
                          <option value="">自定义成员</option>
                          {agents.map((agent) => (
                            <option key={agent.id} value={agent.id}>
                              {agent.name}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="block space-y-1">
                        <span className="block text-2xs text-muted-foreground">成员名称</span>
                        <input
                          type="text"
                          value={member.label}
                          onChange={(e) =>
                            updateMember(index, {
                              label: (e.target.value ||
                                `成员 ${index + 1}`) as typeof TrimmedNonEmptyString.Type,
                            })
                          }
                          className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
                        />
                      </label>

                      <label className="block space-y-1">
                        <span className="block text-2xs text-muted-foreground">权限与方式</span>
                        <select
                          value={member.accessMode}
                          onChange={(e) => {
                            const nextMode = e.target.value as LunaAgentAccessMode;
                            updateMember(index, {
                              accessMode: nextMode,
                              isolation:
                                nextMode === "read-only"
                                  ? "shared"
                                  : (member.isolation ?? "worktree"),
                            });
                          }}
                          className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
                        >
                          <option value="read-only">只读分析（并行调研 / plan）</option>
                          <option value="develop">开发/测试（串行 / 隔离修改）</option>
                        </select>
                      </label>
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <label className="block space-y-1">
                        <span className="block text-2xs text-muted-foreground">分工角色</span>
                        <select
                          value={member.delegationRole}
                          onChange={(e) =>
                            updateMember(index, {
                              delegationRole: e.target.value as LunaDelegationRole,
                            })
                          }
                          className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
                        >
                          {DELEGATION_ROLES.map((item) => (
                            <option key={item.value} value={item.value}>
                              {item.label}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="block space-y-1">
                        <span className="block text-2xs text-muted-foreground">Provider</span>
                        <select
                          value={member.providerInstanceId ?? ""}
                          onChange={(e) => {
                            const nextId = e.target.value;
                            const cand = candidates.find((c) => c.provider.instanceId === nextId);
                            const nextDefaultSlug =
                              resolveLunaVisibleDefaultModelSlug(cand?.provider, settings) ??
                              cand?.defaultModelSlug;
                            updateMember(index, {
                              providerInstanceId: nextId
                                ? TrimmedNonEmptyString.make(nextId)
                                : undefined,
                              model: nextDefaultSlug
                                ? TrimmedNonEmptyString.make(nextDefaultSlug)
                                : undefined,
                            });
                          }}
                          className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
                        >
                          <option value="">由队长选用</option>
                          {candidates.map((cand) => (
                            <option key={cand.provider.instanceId} value={cand.provider.instanceId}>
                              {cand.displayName} ({cand.quota.label})
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="block space-y-1">
                        <span className="block text-2xs text-muted-foreground">模型</span>
                        {memberModels.length > 0 ? (
                          <select
                            value={member.model ?? ""}
                            onChange={(e) =>
                              updateMember(index, {
                                model: e.target.value
                                  ? TrimmedNonEmptyString.make(e.target.value)
                                  : undefined,
                              })
                            }
                            className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:border-ring"
                          >
                            <option value="">默认模型</option>
                            <LunaNativeModelOptionList
                              groups={resolvedMemberModels.groups}
                              hasSubProviders={resolvedMemberModels.hasSubProviders}
                            />
                          </select>
                        ) : (
                          <input
                            type="text"
                            value={member.model ?? ""}
                            onChange={(e) =>
                              updateMember(index, {
                                model: e.target.value
                                  ? TrimmedNonEmptyString.make(e.target.value)
                                  : undefined,
                              })
                            }
                            placeholder="可选模型 slug"
                            className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:border-ring"
                          />
                        )}
                      </label>
                    </div>

                    {!isReadOnly ? (
                      <label className="inline-flex cursor-pointer items-center gap-2 text-2xs text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={(member.isolation ?? "worktree") === "worktree"}
                          onChange={(e) =>
                            updateMember(index, {
                              isolation: (e.target.checked
                                ? "worktree"
                                : "shared") as LunaAgentIsolation,
                            })
                          }
                          className="size-3.5 accent-primary"
                        />
                        <span>在独立 Git Worktree 中隔离执行（推荐）</span>
                      </label>
                    ) : null}

                    <input
                      type="text"
                      value={member.instructions}
                      onChange={(e) => updateMember(index, { instructions: e.target.value })}
                      placeholder="成员职责补充说明（可选）"
                      className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
                    />
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>

        {canAddMember ? (
          <button
            type="button"
            data-luna-squad-add-member="true"
            onClick={addMember}
            className="inline-flex cursor-pointer items-center gap-1 pt-1 text-xs font-medium text-warning-foreground hover:underline"
          >
            <PlusIcon className="size-3.5" />
            <span>添加成员</span>
          </button>
        ) : (
          <p className="text-2xs text-muted-foreground">
            最多支持 {MAX_SQUAD_TOTAL_MEMBERS} 名成员（含队长）。
          </p>
        )}
      </section>

      {/* Captain Instructions */}
      <label className="block space-y-1.5">
        <span className="block text-xs font-medium text-foreground">发给队长的指令（可选）</span>
        <textarea
          rows={3}
          value={draft.captainInstructions}
          onChange={(e) => setDraft((prev) => ({ ...prev, captainInstructions: e.target.value }))}
          placeholder="分工规则、协作方式与验收要求，队长每次接手任务时都会读到"
          className="w-full rounded-lg border border-input bg-background p-3 text-xs text-foreground outline-none focus-visible:border-ring"
        />
      </label>

      {error ? (
        <p className="text-xs text-destructive-foreground" role="alert">
          {error}
        </p>
      ) : null}

      {/* Footer Actions */}
      <div className="flex items-center justify-end gap-2 border-t border-border/60 pt-4">
        <Button variant="outline" disabled={saving} onClick={onCancel}>
          取消
        </Button>
        <Button
          disabled={saving || !canSave}
          data-luna-squad-save="true"
          onClick={() => void handleSave()}
        >
          {saving ? "保存中..." : isEditing ? "保存修改" : "创建团队"}
        </Button>
      </div>
    </div>
  );
}
