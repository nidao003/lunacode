import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LunaAgentPreset, LunaSquad } from "@t3tools/contracts/lunaAgents";
import type {
  LunaTask,
  LunaTaskExecutor,
  LunaTaskLaunchMode,
  LunaTaskWorkspaceMode,
} from "@t3tools/contracts/lunaTasks";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  checkTaskStart,
  describeUnfinishedDependencies,
  unfinishedDependencies,
} from "@t3tools/shared/lunaTasks";
import { AlertCircleIcon, AlertTriangleIcon, PlayIcon } from "lucide-react";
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
import { toastManager } from "../../components/ui/toast";
import { cn } from "~/lib/utils";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import type { Project } from "../../types";
import { evaluateCachedProviderQuota } from "../lunaDelegationDialog.logic";
import { LunaTaskExecutorSelector } from "./LunaNewTaskDialog";

export function LunaTaskLaunchDialog({
  open,
  onOpenChange,
  task,
  allTasks,
  environmentId,
  projects,
  agents,
  squads,
  providers,
  onStarted,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly task: LunaTask;
  readonly allTasks: ReadonlyArray<LunaTask>;
  readonly environmentId: EnvironmentId;
  readonly projects: ReadonlyArray<Project>;
  readonly agents: ReadonlyArray<LunaAgentPreset>;
  readonly squads: ReadonlyArray<LunaSquad>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly onStarted: (threadId: ThreadId) => void;
}) {
  const canStart = useAtomValue(serverEnvironment.startLunaTask.permissionAtom(environmentId));
  const startTask = useAtomCommand(serverEnvironment.startLunaTask, {
    label: "start luna task",
    reportFailure: false,
  });

  const [projectId, setProjectId] = useState<string>(() => task.projectId ?? projects[0]?.id ?? "");
  const [executor, setExecutor] = useState<LunaTaskExecutor>(() => task.executor);
  const [launchMode, setLaunchMode] = useState<LunaTaskLaunchMode>(() => task.launchMode);
  const [workspaceMode, setWorkspaceMode] = useState<LunaTaskWorkspaceMode>(
    () => task.workspaceMode,
  );
  const [planFirst, setPlanFirst] = useState(true);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renderNowMs] = useState(() => Date.now());

  const tasksById = new Map(allTasks.map((t) => [t.id, t]));
  const unfinished = unfinishedDependencies(task, tasksById);
  const startCheck = checkTaskStart(
    {
      status: task.status,
      projectId: projectId ? (projectId as Project["id"]) : undefined,
      dependsOn: task.dependsOn,
    },
    tasksById,
  );
  const planOnly = startCheck.ok && startCheck.planOnly;

  const resolvedProviderId = (() => {
    if (executor.kind === "squad") {
      const squad = squads.find((s) => s.id === executor.squadId);
      const captainPreset = squad?.captainAgentPresetId
        ? agents.find((a) => a.id === squad.captainAgentPresetId)
        : undefined;
      return squad?.captainProviderInstanceId ?? captainPreset?.providerInstanceId;
    }
    if (executor.kind === "agent") {
      const preset = executor.agentPresetId
        ? agents.find((a) => a.id === executor.agentPresetId)
        : undefined;
      return executor.providerInstanceId ?? preset?.providerInstanceId;
    }
    return undefined;
  })();
  const resolvedProvider = resolvedProviderId
    ? providers.find((p) => p.instanceId === resolvedProviderId)
    : undefined;
  const cachedQuota = resolvedProvider
    ? evaluateCachedProviderQuota(resolvedProvider, renderNowMs)
    : null;

  const handleLaunch = async () => {
    if (launching || !canStart || !startCheck.ok || cachedQuota?.status === "exhausted") return;
    setLaunching(true);
    setError(null);

    const effectiveLaunchMode: LunaTaskLaunchMode = planOnly ? "plan" : launchMode;
    const effectiveWsMode: LunaTaskWorkspaceMode =
      planOnly || effectiveLaunchMode === "plan" ? "root" : workspaceMode;

    const result = await startTask({
      environmentId,
      input: {
        id: task.id,
        projectId: projectId as Project["id"],
        executor,
        launchMode: effectiveLaunchMode,
        workspaceMode: effectiveWsMode,
        ...(executor.kind === "squad" ? { planFirst: planOnly || planFirst } : {}),
      },
    });
    setLaunching(false);

    if (result._tag === "Failure") {
      setError(isAtomCommandInterrupted(result) ? null : String(squashAtomCommandFailure(result)));
      return;
    }

    toastManager.add({
      type: "success",
      title: `任务 #${task.shortId} 已启动`,
      description: planOnly ? "存在未完成前置任务，已进入只读规划会话" : "已打开对应执行会话",
    });
    onOpenChange(false);
    onStarted(result.value.threadId);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !launching && onOpenChange(next)}>
      <DialogPopup className="max-w-lg" data-luna-task-launch-dialog="true">
        <DialogHeader>
          <DialogTitle>启动任务 #{task.shortId}</DialogTitle>
          <DialogDescription>{task.title}</DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-4">
            {planOnly ? (
              <div
                data-luna-task-plan-only-banner="true"
                className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning-foreground"
              >
                <AlertTriangleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span>{describeUnfinishedDependencies(unfinished)}</span>
              </div>
            ) : null}

            <label className="block space-y-1">
              <span className="block text-xs font-medium text-foreground">目标项目</span>
              <select
                aria-label="选择任务关联项目"
                value={projectId}
                onChange={(e) => {
                  setProjectId(e.target.value);
                  setError(null);
                }}
                disabled={launching}
                className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
              >
                <option value="">请选择关联项目...</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.title}
                  </option>
                ))}
              </select>
            </label>

            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-foreground">本次执行者</span>
              <LunaTaskExecutorSelector
                executor={executor}
                onChange={setExecutor}
                agents={agents}
                squads={squads}
                providers={providers}
              />
            </div>

            {executor.kind === "squad" ? (
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-foreground">团队协作节奏</span>
                <div className="grid gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setPlanFirst(true)}
                    disabled={launching}
                    className={cn(
                      "cursor-pointer rounded-lg border p-2.5 text-left text-xs transition-colors",
                      planOnly || planFirst
                        ? "border-primary bg-primary/10 text-foreground"
                        : "border-border bg-card text-muted-foreground",
                    )}
                  >
                    <p className="font-medium">先与队长规划（推荐）</p>
                    <p className="mt-0.5 text-2xs text-muted-foreground">
                      确认方案后再派发开发成员改动代码
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlanFirst(false)}
                    disabled={launching || planOnly}
                    className={cn(
                      "cursor-pointer rounded-lg border p-2.5 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-45",
                      !planOnly && !planFirst
                        ? "border-primary bg-primary/10 text-foreground"
                        : "border-border bg-card text-muted-foreground",
                    )}
                  >
                    <p className="font-medium">直接开始执行</p>
                    <p className="mt-0.5 text-2xs text-muted-foreground">
                      由只读队长自主拆分并委派成员落地
                    </p>
                  </button>
                </div>
              </div>
            ) : (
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
                        disabled={launching || (planOnly && item.value === "execute")}
                        onClick={() => setLaunchMode(item.value)}
                        className={cn(
                          "flex-1 cursor-pointer rounded-md border px-2.5 py-1.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-45",
                          (planOnly ? "plan" : launchMode) === item.value
                            ? "border-primary bg-primary/10 font-medium text-foreground"
                            : "border-border bg-card text-muted-foreground",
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
                    ).map((item) => {
                      const disabled =
                        launching ||
                        ((planOnly || launchMode === "plan") && item.value === "worktree");
                      return (
                        <button
                          key={item.value}
                          type="button"
                          disabled={disabled}
                          onClick={() => setWorkspaceMode(item.value)}
                          className={cn(
                            "flex-1 cursor-pointer rounded-md border px-2.5 py-1.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-45",
                            (planOnly || launchMode === "plan" ? "root" : workspaceMode) ===
                              item.value
                              ? "border-primary bg-primary/10 font-medium text-foreground"
                              : "border-border bg-card text-muted-foreground",
                          )}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {cachedQuota?.status === "exhausted" ? (
              <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                <AlertCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span>目标实例缓存配额已耗尽（{cachedQuota.label}），请切换执行实例后再启动。</span>
              </div>
            ) : null}

            {!startCheck.ok ? (
              <p className="text-xs text-warning-foreground">{startCheck.reason}</p>
            ) : null}

            {error ? (
              <p className="text-xs text-destructive" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button variant="outline" disabled={launching} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            disabled={
              launching || !canStart || !startCheck.ok || cachedQuota?.status === "exhausted"
            }
            onClick={() => void handleLaunch()}
            data-luna-confirm-task-launch="true"
          >
            <PlayIcon aria-hidden="true" className="size-3.5" />
            <span>{launching ? "启动中..." : planOnly ? "以只读规划启动" : "开始执行"}</span>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
