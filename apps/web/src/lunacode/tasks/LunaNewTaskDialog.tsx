import type { LunaAgentPreset, LunaSquad } from "@t3tools/contracts/lunaAgents";
import type {
  LunaTask,
  LunaTaskExecutor,
  LunaTaskLaunchMode,
  LunaTaskWorkspaceMode,
} from "@t3tools/contracts/lunaTasks";
import type { ServerProvider } from "@t3tools/contracts/server";
import { checkTaskDependencies } from "@t3tools/shared/lunaTasks";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { cn } from "~/lib/utils";
import type { Project } from "../../types";
import {
  resolveLunaProviderModels,
  resolveLunaVisibleDefaultModelSlug,
  useLunaMergedSettings,
} from "../lunaModelOptions";
import { LunaNativeModelOptionList } from "../LunaModelSelectItems";

export interface LunaTaskExecutorOptionProps {
  readonly executor: LunaTaskExecutor;
  readonly onChange: (next: LunaTaskExecutor) => void;
  readonly agents: ReadonlyArray<LunaAgentPreset>;
  readonly squads: ReadonlyArray<LunaSquad>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly disableSquadSwitch?: boolean;
}

export function LunaTaskExecutorSelector({
  executor,
  onChange,
  agents,
  squads,
  providers,
  disableSquadSwitch = false,
}: LunaTaskExecutorOptionProps) {
  const activeSquads = squads.filter((squad) => squad.archivedAt == null);
  const enabledProviders = providers.filter((p) => p.enabled && p.installed);
  const settings = useLunaMergedSettings();

  const selectedMode: "unassigned" | "agent" | "squad" = executor.kind;
  const agentPresetId = executor.kind === "agent" ? (executor.agentPresetId ?? "") : "";
  const providerInstanceId = executor.kind === "agent" ? (executor.providerInstanceId ?? "") : "";
  const model = executor.kind === "agent" ? (executor.model ?? "") : "";
  const activeProvider = enabledProviders.find((p) => p.instanceId === providerInstanceId);
  const resolvedModels = resolveLunaProviderModels({
    provider: activeProvider,
    settings,
    selectedModelSlug: model,
  });

  const switchMode = (mode: "unassigned" | "agent" | "squad") => {
    if (disableSquadSwitch && (executor.kind === "squad" || mode === "squad")) {
      return;
    }
    if (mode === "unassigned") {
      onChange({ kind: "unassigned" });
      return;
    }
    if (mode === "squad") {
      const firstSquad = activeSquads[0];
      if (!firstSquad) return;
      onChange({ kind: "squad", squadId: firstSquad.id });
      return;
    }
    onChange({
      kind: "agent",
      ...(agents[0] ? { agentPresetId: agents[0].id } : {}),
    });
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => switchMode("unassigned")}
          disabled={disableSquadSwitch && executor.kind === "squad"}
          className={cn(
            "cursor-pointer rounded-md border px-2.5 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50",
            selectedMode === "unassigned"
              ? "border-primary bg-primary/10 font-medium text-foreground"
              : "border-border bg-card text-muted-foreground hover:text-foreground",
          )}
        >
          暂不指定
        </button>
        <button
          type="button"
          onClick={() => switchMode("agent")}
          disabled={disableSquadSwitch && executor.kind === "squad"}
          className={cn(
            "cursor-pointer rounded-md border px-2.5 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50",
            selectedMode === "agent"
              ? "border-primary bg-primary/10 font-medium text-foreground"
              : "border-border bg-card text-muted-foreground hover:text-foreground",
          )}
        >
          单智能体
        </button>
        <button
          type="button"
          onClick={() => switchMode("squad")}
          disabled={activeSquads.length === 0 || (disableSquadSwitch && executor.kind !== "squad")}
          className={cn(
            "cursor-pointer rounded-md border px-2.5 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50",
            selectedMode === "squad"
              ? "border-primary bg-primary/10 font-medium text-foreground"
              : "border-border bg-card text-muted-foreground hover:text-foreground",
          )}
        >
          协作团队
        </button>
      </div>

      {disableSquadSwitch ? (
        <p className="text-2xs text-warning-foreground">
          非「未执行」状态的任务不可切换执行团队，请先「重做」后再更改。
        </p>
      ) : null}

      {executor.kind === "agent" ? (
        <div className="grid gap-2 sm:grid-cols-3">
          <label className="block space-y-1">
            <span className="block text-2xs text-muted-foreground">智能体预设</span>
            <select
              aria-label="智能体预设"
              value={agentPresetId}
              onChange={(e) =>
                onChange({
                  kind: "agent",
                  ...(e.target.value ? { agentPresetId: e.target.value } : {}),
                  ...(providerInstanceId ? { providerInstanceId } : {}),
                  ...(model ? { model } : {}),
                })
              }
              className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
            >
              <option value="">默认 / 不指定预设</option>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="block text-2xs text-muted-foreground">模型实例覆盖</span>
            <select
              aria-label="模型实例"
              value={providerInstanceId}
              onChange={(e) => {
                const nextId = e.target.value;
                const provider = enabledProviders.find((p) => p.instanceId === nextId);
                const firstModel =
                  resolveLunaVisibleDefaultModelSlug(provider, settings) ??
                  provider?.models.find((m) => m.isDefault)?.slug ??
                  provider?.models[0]?.slug;
                onChange({
                  kind: "agent",
                  ...(agentPresetId ? { agentPresetId } : {}),
                  ...(nextId ? { providerInstanceId: nextId } : {}),
                  ...(nextId && firstModel ? { model: firstModel } : {}),
                });
              }}
              className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
            >
              <option value="">跟随预设/项目默认</option>
              {enabledProviders.map((provider) => (
                <option key={provider.instanceId} value={provider.instanceId}>
                  {provider.displayName ?? provider.instanceId}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="block text-2xs text-muted-foreground">模型</span>
            <select
              aria-label="模型"
              value={model}
              disabled={!activeProvider}
              onChange={(e) =>
                onChange({
                  kind: "agent",
                  ...(agentPresetId ? { agentPresetId } : {}),
                  ...(providerInstanceId ? { providerInstanceId } : {}),
                  ...(e.target.value ? { model: e.target.value } : {}),
                })
              }
              className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs text-foreground disabled:opacity-50"
            >
              <option value="">默认模型</option>
              <LunaNativeModelOptionList
                groups={resolvedModels.groups}
                hasSubProviders={resolvedModels.hasSubProviders}
              />
            </select>
          </label>
        </div>
      ) : null}

      {executor.kind === "squad" ? (
        <label className="block space-y-1">
          <span className="block text-2xs text-muted-foreground">指定协作团队</span>
          <select
            aria-label="指定协作团队"
            value={executor.squadId}
            disabled={disableSquadSwitch}
            onChange={(e) => onChange({ kind: "squad", squadId: e.target.value })}
            className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground disabled:opacity-60"
          >
            {activeSquads.map((squad) => (
              <option key={squad.id} value={squad.id}>
                {squad.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </div>
  );
}

export function LunaNewTaskDialog({
  open,
  onOpenChange,
  projects,
  tasks,
  agents,
  squads,
  providers,
  onCreate,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projects: ReadonlyArray<Project>;
  readonly tasks: ReadonlyArray<LunaTask>;
  readonly agents: ReadonlyArray<LunaAgentPreset>;
  readonly squads: ReadonlyArray<LunaSquad>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly onCreate: (input: {
    readonly title: string;
    readonly details: string;
    readonly projectId?: Project["id"] | undefined;
    readonly executor: LunaTaskExecutor;
    readonly dependsOn: ReadonlyArray<LunaTask["id"]>;
    readonly launchMode: LunaTaskLaunchMode;
    readonly workspaceMode: LunaTaskWorkspaceMode;
  }) => Promise<boolean>;
}) {
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [projectId, setProjectId] = useState<string>(() => projects[0]?.id ?? "");
  const [executor, setExecutor] = useState<LunaTaskExecutor>({ kind: "unassigned" });
  const [dependsOn, setDependsOn] = useState<Array<LunaTask["id"]>>([]);
  const [launchMode, setLaunchMode] = useState<LunaTaskLaunchMode>("execute");
  const [workspaceMode, setWorkspaceMode] = useState<LunaTaskWorkspaceMode>("root");
  const [submitting, setSubmitting] = useState(false);

  const tasksById = new Map(tasks.map((t) => [t.id, t]));
  const depError = checkTaskDependencies(tasksById, null, dependsOn);

  const toggleDependency = (depId: LunaTask["id"]) => {
    setDependsOn((prev) =>
      prev.includes(depId) ? prev.filter((id) => id !== depId) : [...prev, depId],
    );
  };

  const handleSubmit = async () => {
    if (!title.trim() || submitting || depError) return;
    setSubmitting(true);
    const ok = await onCreate({
      title: title.trim(),
      details: details.trim(),
      ...(projectId ? { projectId: projectId as Project["id"] } : {}),
      executor,
      dependsOn,
      launchMode,
      workspaceMode: launchMode === "plan" ? "root" : workspaceMode,
    });
    setSubmitting(false);
    if (ok) {
      setTitle("");
      setDetails("");
      setDependsOn([]);
      onOpenChange(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      <DialogPopup className="max-w-xl" data-luna-new-task-dialog="true">
        <DialogHeader>
          <DialogTitle>新建任务</DialogTitle>
          <DialogDescription>创建待办卡片，绑定项目、前置依赖或团队/单智能体。</DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-4">
            <label className="block space-y-1">
              <span className="block text-xs font-medium text-foreground">任务标题</span>
              <input
                type="text"
                autoFocus
                aria-label="任务标题"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：梳理认证模块并补齐边界测试"
                className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-foreground outline-none focus-visible:border-ring"
              />
            </label>

            <label className="block space-y-1">
              <span className="block text-xs font-medium text-foreground">任务说明</span>
              <textarea
                aria-label="任务说明"
                rows={3}
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                placeholder="补充上下文、验收标准、相关文件路径..."
                className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-xs text-foreground outline-none focus-visible:border-ring"
              />
            </label>

            <label className="block space-y-1">
              <span className="block text-xs font-medium text-foreground">关联项目</span>
              <select
                aria-label="关联项目"
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
              >
                <option value="">暂不指定项目（启动前需绑定）</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.title}
                  </option>
                ))}
              </select>
            </label>

            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-foreground">默认执行者</span>
              <LunaTaskExecutorSelector
                executor={executor}
                onChange={setExecutor}
                agents={agents}
                squads={squads}
                providers={providers}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-foreground">启动模式</span>
                <div className="flex gap-2">
                  {(
                    [
                      { value: "execute", label: "直接执行" },
                      { value: "plan", label: "只读规划" },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => setLaunchMode(item.value)}
                      className={cn(
                        "flex-1 cursor-pointer rounded-md border px-2.5 py-1.5 text-xs transition-colors",
                        launchMode === item.value
                          ? "border-primary bg-primary/10 font-medium text-foreground"
                          : "border-border bg-card text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-foreground">工作区方式</span>
                <div className="flex gap-2">
                  {(
                    [
                      { value: "root", label: "主目录" },
                      { value: "worktree", label: "独立 Worktree" },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      disabled={launchMode === "plan" && item.value === "worktree"}
                      onClick={() => setWorkspaceMode(item.value)}
                      className={cn(
                        "flex-1 cursor-pointer rounded-md border px-2.5 py-1.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-45",
                        (launchMode === "plan" ? "root" : workspaceMode) === item.value
                          ? "border-primary bg-primary/10 font-medium text-foreground"
                          : "border-border bg-card text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {tasks.length > 0 ? (
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-foreground">
                  前置依赖任务（未完成前仅允许只读规划）
                </span>
                <div className="max-h-28 space-y-1 overflow-y-auto rounded-lg border border-border/70 bg-background/60 p-2">
                  {tasks.map((candidate) => (
                    <label
                      key={candidate.id}
                      className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-muted/60"
                    >
                      <input
                        type="checkbox"
                        checked={dependsOn.includes(candidate.id)}
                        onChange={() => toggleDependency(candidate.id)}
                        className="size-3.5 accent-primary"
                      />
                      <span className="font-mono text-2xs text-muted-foreground">
                        #{candidate.shortId}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-foreground">
                        {candidate.title}
                      </span>
                    </label>
                  ))}
                </div>
                {depError ? <p className="text-2xs text-destructive">{depError}</p> : null}
              </div>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button variant="outline" disabled={submitting} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            disabled={submitting || !title.trim() || Boolean(depError)}
            onClick={() => void handleSubmit()}
            data-luna-create-task-submit="true"
          >
            {submitting ? "创建中..." : "创建任务"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
