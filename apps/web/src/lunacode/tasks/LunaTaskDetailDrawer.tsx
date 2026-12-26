import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { LunaAgentPreset, LunaSquad } from "@t3tools/contracts/lunaAgents";
import type {
  LunaTask,
  LunaTaskExecutor,
  LunaTaskLaunchMode,
  LunaTaskTransitionAction,
  LunaTaskWorkspaceMode,
} from "@t3tools/contracts/lunaTasks";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  checkTaskDependencies,
  LUNA_TASK_STATUS_META,
  unfinishedDependencies,
} from "@t3tools/shared/lunaTasks";
import { Link } from "@tanstack/react-router";
import {
  CheckCircle2Icon,
  ExternalLinkIcon,
  HistoryIcon,
  PlayIcon,
  RotateCcwIcon,
  SaveIcon,
  SendIcon,
  Trash2Icon,
  XCircleIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "../../components/ui/sheet";
import { requestConfirmDialog } from "../../confirmDialog";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "../../threadRoutes";
import type { Project } from "../../types";
import { LunaTaskExecutorSelector } from "./LunaNewTaskDialog";

export function LunaTaskDetailDrawer({
  open,
  onOpenChange,
  task,
  allTasks,
  environmentId,
  projects,
  agents,
  squads,
  providers,
  onSave,
  onTransition,
  onOpenLaunch,
  onDelete,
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
  readonly onSave: (input: {
    readonly id: LunaTask["id"];
    readonly title: string;
    readonly details: string;
    readonly projectId: Project["id"] | null;
    readonly executor: LunaTaskExecutor;
    readonly dependsOn: ReadonlyArray<LunaTask["id"]>;
    readonly launchMode: LunaTaskLaunchMode;
    readonly workspaceMode: LunaTaskWorkspaceMode;
  }) => Promise<boolean>;
  readonly onTransition: (
    task: LunaTask,
    action: LunaTaskTransitionAction,
    reason?: string,
  ) => Promise<boolean>;
  readonly onOpenLaunch: (task: LunaTask) => void;
  readonly onDelete: (task: LunaTask) => Promise<boolean>;
}) {
  const [title, setTitle] = useState(task.title);
  const [details, setDetails] = useState(task.details);
  const [projectId, setProjectId] = useState<string>(task.projectId ?? "");
  const [executor, setExecutor] = useState<LunaTaskExecutor>(task.executor);
  const [dependsOn, setDependsOn] = useState<Array<LunaTask["id"]>>([...task.dependsOn]);
  const [launchMode, setLaunchMode] = useState<LunaTaskLaunchMode>(task.launchMode);
  const [workspaceMode, setWorkspaceMode] = useState<LunaTaskWorkspaceMode>(task.workspaceMode);
  const [reasonPromptAction, setReasonPromptAction] = useState<"redo" | "cancel" | null>(null);
  const [reasonText, setReasonText] = useState("");
  const [saving, setSaving] = useState(false);

  const tasksById = new Map(allTasks.map((t) => [t.id, t]));
  const statusMeta = LUNA_TASK_STATUS_META[task.status];
  const unfinishedDeps = unfinishedDependencies(task, tasksById);
  const candidateDeps = allTasks.filter((t) => t.id !== task.id);
  const depError = checkTaskDependencies(tasksById, task.id, dependsOn);
  const disableSquadSwitch = task.status !== "pending";

  const toggleDep = (depId: LunaTask["id"]) => {
    setDependsOn((prev) =>
      prev.includes(depId) ? prev.filter((id) => id !== depId) : [...prev, depId],
    );
  };

  const handleSave = async () => {
    if (!title.trim() || depError || saving) return;
    setSaving(true);
    await onSave({
      id: task.id,
      title: title.trim(),
      details: details.trim(),
      projectId: projectId ? (projectId as Project["id"]) : null,
      executor,
      dependsOn,
      launchMode,
      workspaceMode: launchMode === "plan" ? "root" : workspaceMode,
    });
    setSaving(false);
  };

  const handleReasonSubmit = async () => {
    if (!reasonPromptAction || saving) return;
    setSaving(true);
    const ok = await onTransition(task, reasonPromptAction, reasonText.trim() || undefined);
    setSaving(false);
    if (ok) {
      setReasonPromptAction(null);
      setReasonText("");
    }
  };

  const handleDelete = async () => {
    const confirmed = await (requestConfirmDialog(
      `确定删除任务「#${task.shortId} ${task.title}」？关联的历史会话不会被删除。`,
      { variant: "destructive" },
    ) ?? Promise.resolve(true));
    if (!confirmed) return;
    const ok = await onDelete(task);
    if (ok) {
      onOpenChange(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPopup side="right" className="w-full max-w-xl" data-luna-task-detail-drawer={task.id}>
        <SheetHeader>
          <div className="flex flex-wrap items-center gap-2 pr-8">
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
              #{task.shortId}
            </span>
            <Badge size="sm" variant="secondary">
              {statusMeta.label}
            </Badge>
            {task.threadId ? (
              <Link
                to="/$environmentId/$threadId"
                params={buildThreadRouteParams({ environmentId, threadId: task.threadId })}
                className="ml-auto inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs text-foreground hover:bg-accent"
              >
                <ExternalLinkIcon aria-hidden="true" className="size-3.5" />
                <span>打开关联会话</span>
              </Link>
            ) : null}
          </div>
          <SheetTitle>{task.title}</SheetTitle>
          <SheetDescription>{statusMeta.hint}</SheetDescription>
        </SheetHeader>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto border-t border-border/70 p-6">
          {/* Status transitions bar */}
          <div className="space-y-2 rounded-xl border border-border/70 bg-muted/20 p-3">
            <div className="flex flex-wrap items-center gap-2">
              {task.status === "pending" ? (
                <>
                  <Button size="xs" onClick={() => onOpenLaunch(task)}>
                    <PlayIcon aria-hidden="true" className="size-3.5" />
                    <span>启动任务</span>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => void onTransition(task, "mark_done")}
                  >
                    <CheckCircle2Icon aria-hidden="true" className="size-3.5" />
                    <span>直接标为已完成</span>
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setReasonPromptAction("cancel")}>
                    <XCircleIcon aria-hidden="true" className="size-3.5" />
                    <span>取消任务</span>
                  </Button>
                </>
              ) : null}

              {task.status === "running" ? (
                <>
                  <Button size="xs" onClick={() => void onTransition(task, "submit")}>
                    <SendIcon aria-hidden="true" className="size-3.5" />
                    <span>提交待验收</span>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => setReasonPromptAction("redo")}
                    data-luna-task-redo-trigger="true"
                  >
                    <RotateCcwIcon aria-hidden="true" className="size-3.5" />
                    <span>重做</span>
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setReasonPromptAction("cancel")}>
                    <XCircleIcon aria-hidden="true" className="size-3.5" />
                    <span>取消任务</span>
                  </Button>
                </>
              ) : null}

              {task.status === "review" ? (
                <>
                  <Button size="xs" onClick={() => void onTransition(task, "accept")}>
                    <CheckCircle2Icon aria-hidden="true" className="size-3.5" />
                    <span>验收完成</span>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => setReasonPromptAction("redo")}
                    data-luna-task-redo-trigger="true"
                  >
                    <RotateCcwIcon aria-hidden="true" className="size-3.5" />
                    <span>重做</span>
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setReasonPromptAction("cancel")}>
                    <XCircleIcon aria-hidden="true" className="size-3.5" />
                    <span>取消任务</span>
                  </Button>
                </>
              ) : null}

              {task.status === "done" ? (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => setReasonPromptAction("redo")}
                  data-luna-task-redo-trigger="true"
                >
                  <RotateCcwIcon aria-hidden="true" className="size-3.5" />
                  <span>重新返工 / 重做</span>
                </Button>
              ) : null}

              {task.status === "abandoned" ? (
                <Button size="xs" onClick={() => void onTransition(task, "reopen")}>
                  <RotateCcwIcon aria-hidden="true" className="size-3.5" />
                  <span>重新打开</span>
                </Button>
              ) : null}
            </div>

            {reasonPromptAction ? (
              <div className="space-y-2 border-t border-border/60 pt-2">
                <input
                  type="text"
                  value={reasonText}
                  onChange={(e) => setReasonText(e.target.value)}
                  placeholder={
                    reasonPromptAction === "redo"
                      ? "填写重做原因（将注入下次启动提示，可选）"
                      : "填写取消原因（可选）"
                  }
                  className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
                />
                <div className="flex justify-end gap-1.5">
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      setReasonPromptAction(null);
                      setReasonText("");
                    }}
                  >
                    取消
                  </Button>
                  <Button
                    size="xs"
                    disabled={saving}
                    onClick={() => void handleReasonSubmit()}
                    data-luna-task-confirm-reason="true"
                  >
                    确认{reasonPromptAction === "redo" ? "重做" : "取消任务"}
                  </Button>
                </div>
              </div>
            ) : null}

            {task.abandonReason ? (
              <p className="text-2xs text-muted-foreground">取消原因：{task.abandonReason}</p>
            ) : null}
          </div>

          {unfinishedDeps.length > 0 ? (
            <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning-foreground">
              前置任务尚未全部完成（
              {unfinishedDeps.map((d) => `#${d.shortId} ${d.title}`).join("、")}
              ），启动时将自动锁定只读规划模式。
            </div>
          ) : null}

          <div className="space-y-3">
            <label className="block space-y-1">
              <span className="block text-xs font-medium text-foreground">任务标题</span>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-foreground"
              />
            </label>

            <label className="block space-y-1">
              <span className="block text-xs font-medium text-foreground">任务详情</span>
              <textarea
                rows={4}
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                className="w-full rounded-md border border-input bg-background px-2.5 py-2 text-xs text-foreground"
              />
            </label>

            <label className="block space-y-1">
              <span className="block text-xs font-medium text-foreground">关联项目</span>
              <select
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
              >
                <option value="">暂不指定项目</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.title}
                  </option>
                ))}
              </select>
            </label>

            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-foreground">执行者</span>
              <LunaTaskExecutorSelector
                executor={executor}
                onChange={setExecutor}
                agents={agents}
                squads={squads}
                providers={providers}
                disableSquadSwitch={disableSquadSwitch}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <span className="block text-xs font-medium text-foreground">默认启动模式</span>
                <div className="flex gap-2">
                  {(["execute", "plan"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setLaunchMode(mode)}
                      className={cn(
                        "flex-1 cursor-pointer rounded-md border px-2 py-1 text-xs",
                        launchMode === mode
                          ? "border-primary bg-primary/10 font-medium text-foreground"
                          : "border-border bg-card text-muted-foreground",
                      )}
                    >
                      {mode === "execute" ? "直接执行" : "只读规划"}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
                <span className="block text-xs font-medium text-foreground">工作区</span>
                <div className="flex gap-2">
                  {(["root", "worktree"] as const).map((ws) => (
                    <button
                      key={ws}
                      type="button"
                      disabled={launchMode === "plan" && ws === "worktree"}
                      onClick={() => setWorkspaceMode(ws)}
                      className={cn(
                        "flex-1 cursor-pointer rounded-md border px-2 py-1 text-xs disabled:opacity-45",
                        (launchMode === "plan" ? "root" : workspaceMode) === ws
                          ? "border-primary bg-primary/10 font-medium text-foreground"
                          : "border-border bg-card text-muted-foreground",
                      )}
                    >
                      {ws === "root" ? "主目录" : "Worktree"}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {candidateDeps.length > 0 ? (
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-foreground">前置依赖</span>
                <div className="max-h-32 space-y-1 overflow-y-auto rounded-lg border border-border/70 p-2">
                  {candidateDeps.map((dep) => (
                    <label
                      key={dep.id}
                      className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-muted/60"
                    >
                      <input
                        type="checkbox"
                        checked={dependsOn.includes(dep.id)}
                        onChange={() => toggleDep(dep.id)}
                        className="size-3.5 accent-primary"
                      />
                      <span className="font-mono text-2xs text-muted-foreground">
                        #{dep.shortId}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{dep.title}</span>
                    </label>
                  ))}
                </div>
                {depError ? <p className="text-2xs text-destructive">{depError}</p> : null}
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-3">
              <Button
                size="xs"
                variant="destructive-outline"
                onClick={() => void handleDelete()}
                data-luna-task-delete="true"
              >
                <Trash2Icon aria-hidden="true" className="size-3.5" />
                <span>删除任务</span>
              </Button>
              <Button
                size="xs"
                disabled={saving || !title.trim() || Boolean(depError)}
                onClick={() => void handleSave()}
                data-luna-task-save="true"
              >
                <SaveIcon aria-hidden="true" className="size-3.5" />
                <span>{saving ? "保存中..." : "保存修改"}</span>
              </Button>
            </div>
          </div>

          {task.attempts.length > 0 ? (
            <div className="space-y-2 border-t border-border/60 pt-4">
              <h4 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <HistoryIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
                <span>历史尝试记录 ({task.attempts.length})</span>
              </h4>
              <div className="space-y-1.5">
                {task.attempts.map((attempt) => (
                  <div
                    key={attempt.attemptNumber}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/60 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-foreground">
                        第 {attempt.attemptNumber} 次尝试
                      </p>
                      {attempt.reason ? (
                        <p className="mt-0.5 text-2xs text-muted-foreground">{attempt.reason}</p>
                      ) : null}
                    </div>
                    {attempt.threadId ? (
                      <Link
                        to="/$environmentId/$threadId"
                        params={buildThreadRouteParams({
                          environmentId,
                          threadId: attempt.threadId,
                        })}
                        className="shrink-0 text-2xs text-primary hover:underline"
                      >
                        查看会话
                      </Link>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </SheetPopup>
    </Sheet>
  );
}
