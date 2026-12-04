import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  TrimmedNonEmptyString,
  type LunaDiscussionRequirementPreset,
  type ProjectId,
} from "@t3tools/contracts";
import {
  LUNA_DISCUSSION_FORMATS,
  LUNA_DISCUSSION_REQUIREMENT_PRESETS,
  recommendDiscussionFormat,
} from "@t3tools/shared/lunaDiscussion";
import { useNavigate } from "@tanstack/react-router";
import { PlusIcon, ShieldCheckIcon, Trash2Icon, UsersIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "~/lib/utils";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useLunaDiscussionDraftStore } from "./lunaDiscussionDraftStore";
import { LunaDraftModeSwitch } from "./LunaDraftModeSwitch";

const FORMAT_LABELS: Record<string, string> = {
  roundtable: "圆桌讨论",
  review: "代码审查",
  research: "并行调研",
};

export function LunaDiscussionDraftPage() {
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();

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
  const title = useLunaDiscussionDraftStore((s) => s.title);
  const projectId = useLunaDiscussionDraftStore((s) => s.projectId);
  const format = useLunaDiscussionDraftStore((s) => s.format);
  const maxRounds = useLunaDiscussionDraftStore((s) => s.maxRounds);
  const requirements = useLunaDiscussionDraftStore((s) => s.requirements);
  const members = useLunaDiscussionDraftStore((s) => s.members);
  const setTopic = useLunaDiscussionDraftStore((s) => s.setTopic);
  const setTitle = useLunaDiscussionDraftStore((s) => s.setTitle);
  const setProjectId = useLunaDiscussionDraftStore((s) => s.setProjectId);
  const setFormat = useLunaDiscussionDraftStore((s) => s.setFormat);
  const setMaxRounds = useLunaDiscussionDraftStore((s) => s.setMaxRounds);
  const setRequirements = useLunaDiscussionDraftStore((s) => s.setRequirements);
  const setMembers = useLunaDiscussionDraftStore((s) => s.setMembers);
  const resetDraft = useLunaDiscussionDraftStore((s) => s.resetDraft);

  const [submitting, setSubmitting] = useState(false);

  const agents = agentsQuery.data?.agents ?? [];
  const enabledProviders = providers.filter((p) => p.enabled && p.installed);
  const recommended = recommendDiscussionFormat(topic);
  const debateEnabled = requirements.presets.includes("debate");

  const togglePreset = (preset: LunaDiscussionRequirementPreset) => {
    const exists = requirements.presets.includes(preset);
    const nextPresets = exists
      ? requirements.presets.filter((p) => p !== preset)
      : [...requirements.presets, preset];
    setRequirements({ ...requirements, presets: nextPresets });
  };

  const addMemberRow = () => {
    if (members.length >= 5) return;
    const index = members.length + 1;
    setMembers([
      ...members,
      {
        id: `member-${Date.now()}-${index}`,
        label: `成员 ${index}`,
        agentPresetId: "",
        providerInstanceId: "",
        model: "",
      },
    ]);
  };

  const removeMemberRow = (id: string) => {
    if (members.length <= 2) return;
    setMembers(members.filter((m) => m.id !== id));
  };

  const updateMemberRow = (id: string, patch: Partial<(typeof members)[number]>) => {
    setMembers(members.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  };

  const handleSubmit = async () => {
    if (!environmentId || !topic.trim() || members.length < 2 || submitting) return;
    if (members.some((m) => !m.label.trim())) {
      toastManager.add({ type: "error", title: "请填写每位参与成员的名称" });
      return;
    }

    setSubmitting(true);
    const res = await createDiscussion({
      environmentId,
      input: {
        topic: TrimmedNonEmptyString.make(topic.trim()),
        ...(title.trim() ? { title: TrimmedNonEmptyString.make(title.trim()) } : {}),
        format,
        maxRounds,
        ...(projectId ? { projectId: projectId as ProjectId } : {}),
        requirements,
        members: members.map((m) => ({
          id: TrimmedNonEmptyString.make(m.id),
          label: TrimmedNonEmptyString.make(m.label.trim()),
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

  return (
    <div
      data-luna-discussion-draft-page="true"
      className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto bg-background px-6 py-8"
    >
      <div className="mx-auto w-full max-w-3xl space-y-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <LunaDraftModeSwitch
            mode="discussion"
            activeProjectId={projectId ? (projectId as ProjectId) : null}
          />
          <div>
            <h1 className="text-xl font-semibold text-foreground">发起多智能体群聊讨论</h1>
            <p className="mt-1 text-xs text-muted-foreground">
              所有讨论成员运行在严格只读后台线程（不改动工作区，不刷屏侧栏），可随时插话、暂停或一键转看板任务。
            </p>
          </div>
        </div>

        <section className="space-y-4 rounded-2xl border border-border/80 bg-card/70 p-5 shadow-2xs">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="luna-disc-topic" className="text-xs font-medium text-foreground">
                讨论议题
              </label>
              {format === "auto" && topic.trim() ? (
                <Badge
                  size="sm"
                  variant="secondary"
                  data-luna-discussion-recommended-format={recommended}
                >
                  <ShieldCheckIcon aria-hidden="true" className="mr-1 size-3" />
                  <span>将按「{FORMAT_LABELS[recommended]}」自动启动</span>
                </Badge>
              ) : null}
            </div>
            <textarea
              id="luna-disc-topic"
              rows={3}
              data-luna-discussion-topic="true"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="例如：对比评估当前项目状态层的并发风险，或对某模块代码审查并输出可执行结论..."
              className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground outline-none focus-visible:border-ring"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block space-y-1">
              <span className="block text-2xs font-medium text-muted-foreground">标题（可选）</span>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="默认从首行自动提取"
                className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
              />
            </label>

            <label className="block space-y-1">
              <span className="block text-2xs font-medium text-muted-foreground">
                关联项目（可选）
              </span>
              <select
                aria-label="讨论关联项目"
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
              >
                <option value="">无项目（自动使用临时工作区）</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.title}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="block text-2xs font-medium text-muted-foreground">轮次上限</span>
              <select
                aria-label="轮次上限"
                value={maxRounds}
                onChange={(e) => setMaxRounds(Number(e.target.value))}
                className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
              >
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <option key={n} value={n}>
                    最多 {n} 轮
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-foreground">讨论模式</span>
            <div className="grid gap-2 sm:grid-cols-2">
              {LUNA_DISCUSSION_FORMATS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-luna-discussion-format={item.id}
                  onClick={() => setFormat(item.id)}
                  className={cn(
                    "cursor-pointer rounded-xl border p-2.5 text-left transition-colors",
                    format === item.id
                      ? "border-primary bg-primary/10"
                      : "border-border/70 bg-background hover:border-border",
                  )}
                >
                  <p className="text-xs font-semibold text-foreground">{item.label}</p>
                  <p className="mt-0.5 text-2xs text-muted-foreground">{item.hint}</p>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <span className="block text-xs font-medium text-foreground">讨论要求与风格</span>
            <div className="flex flex-wrap gap-1.5">
              {LUNA_DISCUSSION_REQUIREMENT_PRESETS.map((preset) => {
                const active = requirements.presets.includes(preset.id);
                return (
                  <Tooltip key={preset.id}>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          data-luna-discussion-preset={preset.id}
                          onClick={() => togglePreset(preset.id)}
                          className={cn(
                            "cursor-pointer rounded-full border px-3 py-1 text-xs transition-colors",
                            active
                              ? "border-primary bg-primary/10 font-medium text-foreground"
                              : "border-border bg-background text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {preset.label}
                        </button>
                      }
                    />
                    <TooltipPopup>{preset.description}</TooltipPopup>
                  </Tooltip>
                );
              })}
            </div>
            <input
              type="text"
              value={requirements.custom ?? ""}
              onChange={(e) => setRequirements({ ...requirements, custom: e.target.value })}
              placeholder="补充讨论规则或验收标准（可选）..."
              className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
            />
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <UsersIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
                <span>讨论成员 ({members.length}/5，至少 2 名)</span>
              </span>
              <Button
                size="xs"
                variant="outline"
                disabled={members.length >= 5}
                onClick={addMemberRow}
                data-luna-discussion-add-member="true"
              >
                <PlusIcon aria-hidden="true" className="size-3.5" />
                <span>添加成员</span>
              </Button>
            </div>

            <div className="space-y-2">
              {members.map((member, idx) => {
                const selectedProvider = enabledProviders.find(
                  (p) => p.instanceId === member.providerInstanceId,
                );
                return (
                  <div
                    key={member.id}
                    data-luna-discussion-member-row={member.id}
                    className="space-y-2 rounded-xl border border-border/70 bg-background/80 p-3"
                  >
                    <div className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_1fr_auto]">
                      <input
                        type="text"
                        aria-label={`成员 ${idx + 1} 名称`}
                        value={member.label}
                        onChange={(e) => updateMemberRow(member.id, { label: e.target.value })}
                        placeholder="成员角色名称"
                        className="h-8 rounded-md border border-input bg-background px-2.5 text-xs font-medium text-foreground"
                      />

                      <select
                        aria-label={`成员 ${idx + 1} 智能体预设`}
                        value={member.agentPresetId}
                        onChange={(e) => {
                          const preset = agents.find((a) => a.id === e.target.value);
                          updateMemberRow(member.id, {
                            agentPresetId: e.target.value,
                            ...(preset && !member.label.trim() ? { label: preset.name } : {}),
                          });
                        }}
                        className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                      >
                        <option value="">自由角色（无预设）</option>
                        {agents.map((agent) => (
                          <option key={agent.id} value={agent.id}>
                            {agent.name}
                          </option>
                        ))}
                      </select>

                      <select
                        aria-label={`成员 ${idx + 1} 实例`}
                        value={member.providerInstanceId}
                        onChange={(e) => {
                          const prov = enabledProviders.find(
                            (p) => p.instanceId === e.target.value,
                          );
                          const defaultModel =
                            prov?.models.find((m) => m.isDefault)?.slug ??
                            prov?.models[0]?.slug ??
                            "";
                          updateMemberRow(member.id, {
                            providerInstanceId: e.target.value,
                            model: e.target.value ? defaultModel : "",
                          });
                        }}
                        className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                      >
                        <option value="">默认实例</option>
                        {enabledProviders.map((provider) => (
                          <option key={provider.instanceId} value={provider.instanceId}>
                            {provider.displayName ?? provider.instanceId}
                          </option>
                        ))}
                      </select>

                      <select
                        aria-label={`成员 ${idx + 1} 模型`}
                        value={member.model}
                        disabled={!selectedProvider}
                        onChange={(e) => updateMemberRow(member.id, { model: e.target.value })}
                        className="h-8 rounded-md border border-input bg-background px-2 font-mono text-xs text-foreground disabled:opacity-50"
                      >
                        <option value="">默认模型</option>
                        {(selectedProvider?.models ?? []).map((m) => (
                          <option key={m.slug} value={m.slug}>
                            {m.name}
                          </option>
                        ))}
                      </select>

                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`移除成员 ${member.label}`}
                        disabled={members.length <= 2}
                        onClick={() => removeMemberRow(member.id)}
                      >
                        <Trash2Icon aria-hidden="true" className="size-3.5 text-muted-foreground" />
                      </Button>
                    </div>

                    {debateEnabled ? (
                      <input
                        type="text"
                        data-luna-discussion-stance={member.id}
                        value={requirements.debateStances?.[member.id] ?? ""}
                        onChange={(e) =>
                          setRequirements({
                            ...requirements,
                            debateStances: {
                              ...requirements.debateStances,
                              [member.id]: e.target.value,
                            },
                          })
                        }
                        placeholder={`为「${member.label || `成员 ${idx + 1}`}」设定辩论立场（例如：正方 · 坚持拆微服务）`}
                        className="h-7 w-full rounded-md border border-dashed border-primary/40 bg-primary/5 px-2.5 text-2xs text-foreground outline-none focus-visible:border-primary"
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              disabled={submitting || !canCreate || !topic.trim() || members.length < 2}
              onClick={() => void handleSubmit()}
              data-luna-create-discussion="true"
            >
              {submitting ? "创建讨论中..." : "发起群聊讨论"}
            </Button>
          </div>
        </section>
      </div>
    </div>
  );
}
