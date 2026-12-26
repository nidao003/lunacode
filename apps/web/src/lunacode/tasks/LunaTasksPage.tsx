import { useAtomValue } from "@effect/atom-react";
import {
  squashAtomCommandFailure,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  LunaTask,
  LunaTaskExecutor,
  LunaTaskLaunchMode,
  LunaTaskStatus,
  LunaTaskTransitionAction,
  LunaTaskWorkspaceMode,
} from "@t3tools/contracts/lunaTasks";
import {
  filterAndSortLunaTasks,
  LUNA_TASK_BOARD_STATUSES,
  LUNA_TASK_STATUS_META,
  type LunaTaskSortKey,
} from "@t3tools/shared/lunaTasks";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  CheckCircle2Icon,
  CircleDashedIcon,
  ClipboardCheckIcon,
  EyeOffIcon,
  Loader2Icon,
  PlusIcon,
  SearchIcon,
  XCircleIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../../workspaceTitlebar";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { LunaNewTaskDialog } from "./LunaNewTaskDialog";
import { LunaTaskCard } from "./LunaTaskCard";
import { LunaTaskDetailDrawer } from "./LunaTaskDetailDrawer";
import { LunaTaskLaunchDialog } from "./LunaTaskLaunchDialog";
import { LunaTaskQuickAdd } from "./LunaTaskQuickAdd";

export interface TasksPageSearch {
  readonly new?: string | undefined;
  readonly task?: string | undefined;
}

const DONE_COLLAPSED_LIMIT = 10;

function renderStatusIcon(status: LunaTaskStatus) {
  switch (status) {
    case "pending":
      return <CircleDashedIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />;
    case "running":
      return <Loader2Icon aria-hidden="true" className="size-3.5 text-info-foreground" />;
    case "review":
      return <ClipboardCheckIcon aria-hidden="true" className="size-3.5 text-warning-foreground" />;
    case "done":
      return <CheckCircle2Icon aria-hidden="true" className="size-3.5 text-success-foreground" />;
    case "abandoned":
      return <XCircleIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />;
  }
}

export function LunaTasksPage() {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as TasksPageSearch;
  const environmentId = usePrimaryEnvironmentId();

  const tasksQuery = useEnvironmentQuery(
    environmentId ? serverEnvironment.lunaTasks({ environmentId, input: {} }) : null,
  );
  const agentsQuery = useEnvironmentQuery(
    environmentId ? serverEnvironment.lunaAgents({ environmentId, input: {} }) : null,
  );
  const squadsQuery = useEnvironmentQuery(
    environmentId ? serverEnvironment.lunaSquads({ environmentId, input: {} }) : null,
  );
  const providers =
    useAtomValue(
      environmentId
        ? serverEnvironment.providersValueAtom(environmentId)
        : serverEnvironment.providersValueAtom("local" as never),
    ) ?? EMPTY_SERVER_PROVIDERS;
  const allProjects = useProjects().filter(
    (project) =>
      (!environmentId || project.environmentId === environmentId) && project.archivedAt == null,
  );

  const createTask = useAtomCommand(serverEnvironment.createLunaTask, {
    label: "create luna task",
    reportFailure: false,
  });
  const updateTask = useAtomCommand(serverEnvironment.updateLunaTask, {
    label: "update luna task",
    reportFailure: false,
  });
  const transitionTask = useAtomCommand(serverEnvironment.transitionLunaTask, {
    label: "transition luna task",
    reportFailure: false,
  });
  const deleteTask = useAtomCommand(serverEnvironment.deleteLunaTask, {
    label: "delete luna task",
    reportFailure: false,
  });

  const [query, setQuery] = useState("");
  const [projectFilter, setProjectFilter] = useState("all");
  const [executorFilter, setExecutorFilter] = useState("all");
  const [sortKey, setSortKey] = useState<LunaTaskSortKey>("created");
  const [showAbandoned, setShowAbandoned] = useState(false);
  const [doneExpanded, setDoneExpanded] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [manualNewDialogOpen, setManualNewDialogOpen] = useState(false);
  const [drawerTaskId, setDrawerTaskId] = useState<string | null>(null);
  const [launchTask, setLaunchTask] = useState<LunaTask | null>(null);

  const newDialogOpen = manualNewDialogOpen || search.new === "1";
  const closeNewDialog = () => {
    setManualNewDialogOpen(false);
    if (search.new) {
      void navigate({
        to: "/tasks",
        search: search.task ? { task: search.task } : {},
        replace: true,
      });
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers global keyboard shortcuts (n / Cmd+N) on window while tasks page is mounted
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "n") {
        event.preventDefault();
        setManualNewDialogOpen(true);
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName ?? "";
      if (
        tagName === "INPUT" ||
        tagName === "TEXTAREA" ||
        tagName === "SELECT" ||
        target?.isContentEditable
      ) {
        return;
      }
      if (event.key.toLowerCase() === "n") {
        event.preventDefault();
        setQuickAddOpen(true);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const rawTasks = tasksQuery.data?.tasks ?? [];
  const agents = agentsQuery.data?.agents ?? [];
  const squads = squadsQuery.data?.squads ?? [];

  const filteredTasks = filterAndSortLunaTasks(rawTasks, {
    query,
    projectId: projectFilter,
    executorKey: executorFilter,
    sort: sortKey,
  });

  const tasksById = new Map(rawTasks.map((t) => [t.id, t]));
  const projectsById = new Map(allProjects.map((p) => [p.id, p]));
  const agentsById = new Map(agents.map((a) => [a.id, a]));
  const squadsById = new Map(squads.map((s) => [s.id, s]));

  const activeDetailId = drawerTaskId ?? search.task ?? null;
  const detailTask = activeDetailId ? (tasksById.get(activeDetailId) ?? null) : null;
  const closeDetailDrawer = () => {
    setDrawerTaskId(null);
    if (search.task) {
      void navigate({
        to: "/tasks",
        search: search.new ? { new: search.new } : {},
        replace: true,
      });
    }
  };

  const abandonedCount = filteredTasks.filter((t) => t.status === "abandoned").length;
  const visibleStatuses: ReadonlyArray<LunaTaskStatus> = showAbandoned
    ? [...LUNA_TASK_BOARD_STATUSES, "abandoned"]
    : LUNA_TASK_BOARD_STATUSES;

  const handleQuickCreate = async (title: string): Promise<boolean> => {
    if (!environmentId) return false;
    const res = await createTask({
      environmentId,
      input: { title },
    });
    if (res._tag === "Failure") {
      if (!isAtomCommandInterrupted(res)) {
        toastManager.add({ type: "error", title: String(squashAtomCommandFailure(res)) });
      }
      return false;
    }
    return true;
  };

  const handleFullCreate = async (input: {
    readonly title: string;
    readonly details: string;
    readonly projectId?: LunaTask["projectId"] | undefined;
    readonly executor: LunaTaskExecutor;
    readonly dependsOn: ReadonlyArray<LunaTask["id"]>;
    readonly launchMode: LunaTaskLaunchMode;
    readonly workspaceMode: LunaTaskWorkspaceMode;
  }): Promise<boolean> => {
    if (!environmentId) return false;
    const res = await createTask({
      environmentId,
      input,
    });
    if (res._tag === "Failure") {
      if (!isAtomCommandInterrupted(res)) {
        toastManager.add({ type: "error", title: String(squashAtomCommandFailure(res)) });
      }
      return false;
    }
    toastManager.add({
      type: "success",
      title: `已创建任务 #${res.value.task.shortId}`,
    });
    return true;
  };

  const handleUpdate = async (input: {
    readonly id: LunaTask["id"];
    readonly title: string;
    readonly details: string;
    readonly projectId: LunaTask["projectId"] | null;
    readonly executor: LunaTaskExecutor;
    readonly dependsOn: ReadonlyArray<LunaTask["id"]>;
    readonly launchMode: LunaTaskLaunchMode;
    readonly workspaceMode: LunaTaskWorkspaceMode;
  }): Promise<boolean> => {
    if (!environmentId) return false;
    const res = await updateTask({ environmentId, input });
    if (res._tag === "Failure") {
      if (!isAtomCommandInterrupted(res)) {
        toastManager.add({ type: "error", title: String(squashAtomCommandFailure(res)) });
      }
      return false;
    }
    toastManager.add({ type: "success", title: "任务已更新" });
    return true;
  };

  const handleTransition = async (
    task: LunaTask,
    action: LunaTaskTransitionAction,
    reason?: string,
  ): Promise<boolean> => {
    if (!environmentId) return false;
    const res = await transitionTask({
      environmentId,
      input: { id: task.id, action, ...(reason ? { reason } : {}) },
    });
    if (res._tag === "Failure") {
      if (!isAtomCommandInterrupted(res)) {
        toastManager.add({ type: "error", title: String(squashAtomCommandFailure(res)) });
      }
      return false;
    }
    return true;
  };

  const handleDelete = async (task: LunaTask): Promise<boolean> => {
    if (!environmentId) return false;
    const res = await deleteTask({
      environmentId,
      input: { id: task.id },
    });
    if (res._tag === "Failure") {
      if (!isAtomCommandInterrupted(res)) {
        toastManager.add({ type: "error", title: String(squashAtomCommandFailure(res)) });
      }
      return false;
    }
    toastManager.add({ type: "success", title: `已删除任务 #${task.shortId}` });
    return true;
  };

  const handleStarted = (threadId: ThreadId) => {
    if (!environmentId) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({ environmentId, threadId }),
    });
  };

  return (
    <div
      data-luna-tasks-page="true"
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      {/* Header toolbar matching Antumi Kanban layout */}
      <header
        data-luna-tasks-header="true"
        className={cn(
          "flex min-h-[var(--workspace-topbar-height)] flex-wrap items-center gap-3 border-b border-border/70 py-2.5 pl-(--workspace-gutter-start) pr-(--workspace-gutter-end)",
          isElectron && "drag-region wco:pr-(--workspace-native-controls-inset)",
          COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
        )}
      >
        <div className="flex items-center gap-2">
          <h1 className="text-base font-semibold text-foreground">任务</h1>
          <Badge size="sm" variant="secondary">
            {filteredTasks.filter((t) => t.status !== "abandoned").length}
          </Badge>
        </div>

        <label className="relative min-w-[200px] flex-1 max-w-xs">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="search"
            aria-label="筛选任务"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="标题、来源编号或任务 id"
            className="h-8 w-full rounded-md border border-input bg-background pr-2.5 pl-8 text-xs text-foreground outline-none focus-visible:border-ring"
          />
        </label>

        <select
          aria-label="按项目筛选"
          value={projectFilter}
          onChange={(e) => setProjectFilter(e.target.value)}
          className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
        >
          <option value="all">全部项目</option>
          <option value="none">未关联项目</option>
          {allProjects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.title}
            </option>
          ))}
        </select>

        <select
          aria-label="按执行者筛选"
          value={executorFilter}
          onChange={(e) => setExecutorFilter(e.target.value)}
          className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
        >
          <option value="all">全部执行者</option>
          <option value="unassigned">未分配执行者</option>
          {squads
            .filter((s) => s.archivedAt == null)
            .map((squad) => (
              <option key={squad.id} value={`squad:${squad.id}`}>
                团队 · {squad.name}
              </option>
            ))}
          {agents.map((agent) => (
            <option key={agent.id} value={`preset:${agent.id}`}>
              智能体 · {agent.name}
            </option>
          ))}
        </select>

        <div className="ml-auto flex flex-wrap items-center gap-2 [-webkit-app-region:no-drag]">
          <button
            type="button"
            data-luna-tasks-toggle-abandoned="true"
            onClick={() => setShowAbandoned((prev) => !prev)}
            className={cn(
              "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors",
              showAbandoned
                ? "border-primary/40 bg-primary/10 text-foreground"
                : "border-border bg-card text-muted-foreground hover:text-foreground",
            )}
          >
            <EyeOffIcon aria-hidden="true" className="size-3.5" />
            <span>已取消 {abandonedCount > 0 ? `(${abandonedCount})` : ""}</span>
          </button>

          <select
            aria-label="排序方式"
            value={sortKey}
            onChange={(e) => setSortKey(e.target.value as LunaTaskSortKey)}
            className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
          >
            <option value="created">按创建时间</option>
            <option value="recent">按最近更新</option>
            <option value="title">按标题</option>
          </select>

          <Button
            size="sm"
            onClick={() => setManualNewDialogOpen(true)}
            data-luna-open-new-task-dialog="true"
          >
            <PlusIcon aria-hidden="true" className="size-3.5" />
            <span>新建任务</span>
            <kbd className="ml-1 rounded bg-primary-foreground/20 px-1 font-sans text-3xs">⌘N</kbd>
          </Button>
        </div>
      </header>

      {/* Kanban columns */}
      <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-4">
        {visibleStatuses.map((status) => {
          const allInColumn = filteredTasks.filter((t) => t.status === status);
          const isDoneCollapsed =
            status === "done" && !doneExpanded && allInColumn.length > DONE_COLLAPSED_LIMIT;
          const visibleCards = isDoneCollapsed
            ? allInColumn.slice(0, DONE_COLLAPSED_LIMIT)
            : allInColumn;
          const meta = LUNA_TASK_STATUS_META[status];

          return (
            <section
              key={status}
              data-luna-task-column={status}
              aria-label={meta.label}
              className={cn(
                "flex min-w-[270px] flex-1 flex-col rounded-xl border border-border/60 p-2.5",
                status === "pending" && "bg-muted/25",
                status === "running" && "bg-info/5",
                status === "review" && "bg-warning/5",
                status === "done" && "bg-success/5",
                status === "abandoned" && "bg-muted/15",
              )}
            >
              <header className="mb-2.5 flex items-center justify-between px-1">
                <div className="flex items-center gap-1.5">
                  {renderStatusIcon(status)}
                  <h2 className="text-xs font-semibold text-foreground">{meta.label}</h2>
                  <span className="text-2xs tabular-nums text-muted-foreground">
                    {allInColumn.length}
                  </span>
                </div>
              </header>

              <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
                {status === "pending" ? (
                  quickAddOpen ? (
                    <LunaTaskQuickAdd
                      onClose={() => setQuickAddOpen(false)}
                      onCreate={handleQuickCreate}
                    />
                  ) : (
                    <button
                      type="button"
                      data-luna-task-quick-add-trigger="true"
                      onClick={() => setQuickAddOpen(true)}
                      className="flex h-9 w-full cursor-pointer items-center justify-between rounded-lg border border-dashed border-border/80 bg-background/70 px-3 text-xs text-muted-foreground transition-colors hover:border-border hover:text-foreground"
                    >
                      <span>+ 写下一个任务</span>
                      <kbd className="rounded border border-border px-1.5 py-0.5 font-mono text-3xs">
                        N
                      </kbd>
                    </button>
                  )
                ) : null}

                {visibleCards.length === 0 ? (
                  <div className="flex h-14 items-center justify-center rounded-lg border border-dashed border-border/60 text-xs text-muted-foreground">
                    空
                  </div>
                ) : (
                  visibleCards.map((task) =>
                    environmentId ? (
                      <LunaTaskCard
                        key={task.id}
                        task={task}
                        environmentId={environmentId}
                        tasksById={tasksById}
                        projectsById={projectsById}
                        agentsById={agentsById}
                        squadsById={squadsById}
                        onOpenDetail={(item) => setDrawerTaskId(item.id)}
                        onOpenLaunch={(item) => setLaunchTask(item)}
                        onTransition={(item, action) => void handleTransition(item, action)}
                      />
                    ) : null,
                  )
                )}

                {status === "done" && allInColumn.length > DONE_COLLAPSED_LIMIT ? (
                  <button
                    type="button"
                    onClick={() => setDoneExpanded((prev) => !prev)}
                    className="mt-1 w-full cursor-pointer rounded-md py-1.5 text-center text-xs text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                  >
                    {doneExpanded
                      ? "收起已完成列表"
                      : `展开其余 ${allInColumn.length - DONE_COLLAPSED_LIMIT} 项`}
                  </button>
                ) : null}
              </div>
            </section>
          );
        })}
      </div>

      <LunaNewTaskDialog
        open={newDialogOpen}
        onOpenChange={(next) => {
          if (!next) {
            closeNewDialog();
          } else {
            setManualNewDialogOpen(true);
          }
        }}
        projects={allProjects}
        tasks={rawTasks}
        agents={agents}
        squads={squads}
        providers={providers}
        onCreate={handleFullCreate}
      />

      {detailTask && environmentId ? (
        <LunaTaskDetailDrawer
          key={detailTask.id}
          open={detailTask !== null}
          onOpenChange={(next) => {
            if (!next) closeDetailDrawer();
          }}
          task={detailTask}
          allTasks={rawTasks}
          environmentId={environmentId}
          projects={allProjects}
          agents={agents}
          squads={squads}
          providers={providers}
          onSave={handleUpdate}
          onTransition={handleTransition}
          onOpenLaunch={(item) => setLaunchTask(item)}
          onDelete={handleDelete}
        />
      ) : null}

      {launchTask && environmentId ? (
        <LunaTaskLaunchDialog
          key={launchTask.id}
          open={launchTask !== null}
          onOpenChange={(next) => {
            if (!next) setLaunchTask(null);
          }}
          task={launchTask}
          allTasks={rawTasks}
          environmentId={environmentId}
          projects={allProjects}
          agents={agents}
          squads={squads}
          providers={providers}
          onStarted={handleStarted}
        />
      ) : null}
    </div>
  );
}
