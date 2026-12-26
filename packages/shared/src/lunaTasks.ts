import type {
  LunaTask,
  LunaTaskExecutor,
  LunaTaskStatus,
  LunaTaskTransitionAction,
} from "@t3tools/contracts/lunaTasks";

export const LUNA_TASK_BOARD_STATUSES = [
  "pending",
  "running",
  "review",
  "done",
] as const satisfies ReadonlyArray<LunaTaskStatus>;

export const LUNA_TASK_STATUS_META: Readonly<
  Record<LunaTaskStatus, { readonly label: string; readonly hint: string }>
> = {
  pending: { label: "未执行", hint: "等待分配或启动的任务" },
  running: { label: "执行中", hint: "已创建会话并正在执行" },
  review: { label: "待验收", hint: "已提交结果，等待人工检查或验收" },
  done: { label: "已完成", hint: "已验收闭环，可随时重做或回顾会话" },
  abandoned: { label: "已取消", hint: "已放弃的任务，可随时重新打开" },
};

export type LunaTaskSortKey = "recent" | "created" | "title";

export function checkTaskDependencies(
  tasksById: ReadonlyMap<string, LunaTask>,
  taskId: string | null,
  dependsOn: readonly string[],
): string | null {
  for (const depId of dependsOn) {
    if (taskId !== null && depId === taskId) {
      return "任务不能依赖自己。";
    }
    if (!tasksById.has(depId)) {
      return `前置任务「${depId}」不存在或已删除。`;
    }
  }
  if (taskId === null) {
    return null;
  }

  // DFS from each direct dependency to detect paths reaching back to `taskId`.
  const visited = new Set<string>();
  const stack = [...dependsOn];
  while (stack.length > 0) {
    const currentId = stack.pop()!;
    if (currentId === taskId) {
      return "任务不能直接或间接形成循环依赖。";
    }
    if (visited.has(currentId)) continue;
    visited.add(currentId);
    const current = tasksById.get(currentId);
    if (!current) continue;
    for (const parentId of current.dependsOn) {
      if (!visited.has(parentId)) {
        stack.push(parentId);
      }
    }
  }
  return null;
}

export function unfinishedDependencies(
  task: Pick<LunaTask, "dependsOn">,
  tasksById: ReadonlyMap<string, LunaTask>,
): ReadonlyArray<LunaTask> {
  const result: Array<LunaTask> = [];
  for (const depId of task.dependsOn) {
    const dep = tasksById.get(depId);
    if (dep && dep.status !== "done") {
      result.push(dep);
    }
  }
  return result;
}

export function describeUnfinishedDependencies(unfinished: ReadonlyArray<LunaTask>): string {
  if (unfinished.length === 0) return "";
  const names = unfinished
    .slice(0, 3)
    .map((dep) => `「${dep.title}」`)
    .join("、");
  const extra = unfinished.length > 3 ? ` 等 ${unfinished.length} 项` : "";
  return `等待前置任务${names}${extra}完成；当前仅可先以只读规划模式启动。`;
}

export type TaskStartCheckResult =
  | { readonly ok: true; readonly planOnly: boolean; readonly unfinishedCount: number }
  | { readonly ok: false; readonly reason: string };

export function checkTaskStart(
  task: Pick<LunaTask, "status" | "projectId" | "dependsOn">,
  tasksById: ReadonlyMap<string, LunaTask>,
): TaskStartCheckResult {
  if (task.status !== "pending") {
    return { ok: false, reason: "只有「未执行」状态的任务才能启动。" };
  }
  if (!task.projectId) {
    return { ok: false, reason: "请先为任务选择关联项目后再启动。" };
  }
  const unfinished = unfinishedDependencies(task, tasksById);
  return {
    ok: true,
    planOnly: unfinished.length > 0,
    unfinishedCount: unfinished.length,
  };
}

export type TaskTransitionCheckResult =
  | { readonly ok: true; readonly nextStatus: LunaTaskStatus }
  | { readonly ok: false; readonly reason: string };

export function checkTaskTransition(
  task: Pick<LunaTask, "status" | "threadId">,
  action: LunaTaskTransitionAction,
): TaskTransitionCheckResult {
  switch (action) {
    case "submit":
      return task.status === "running"
        ? { ok: true, nextStatus: "review" }
        : { ok: false, reason: "只有「执行中」的任务才能提交待验收。" };
    case "accept":
      return task.status === "review"
        ? { ok: true, nextStatus: "done" }
        : { ok: false, reason: "只有「待验收」的任务才能验收完成。" };
    case "mark_done":
      return task.status === "pending" || task.status === "running" || task.status === "review"
        ? { ok: true, nextStatus: "done" }
        : { ok: false, reason: "当前状态不支持直接标记完成。" };
    case "redo":
      return task.status === "running" || task.status === "review" || task.status === "done"
        ? { ok: true, nextStatus: "pending" }
        : { ok: false, reason: "未执行或已取消的任务请直接启动或重新打开。" };
    case "cancel":
      return task.status === "pending" || task.status === "running" || task.status === "review"
        ? { ok: true, nextStatus: "abandoned" }
        : { ok: false, reason: "已完成或已取消的任务无法再次取消。" };
    case "reopen":
      return task.status === "abandoned"
        ? { ok: true, nextStatus: task.threadId ? "review" : "pending" }
        : { ok: false, reason: "只有「已取消」的任务可以重新打开。" };
  }
}

function executorFilterKey(executor: LunaTaskExecutor): string {
  switch (executor.kind) {
    case "unassigned":
      return "unassigned";
    case "squad":
      return `squad:${executor.squadId}`;
    case "agent":
      if (executor.agentPresetId) return `preset:${executor.agentPresetId}`;
      if (executor.providerInstanceId) return `provider:${executor.providerInstanceId}`;
      return "agent:auto";
  }
}

export function filterAndSortLunaTasks(
  tasks: ReadonlyArray<LunaTask>,
  options: {
    readonly query?: string | undefined;
    readonly projectId?: string | undefined;
    readonly executorKey?: string | undefined;
    readonly sort?: LunaTaskSortKey | undefined;
  },
): ReadonlyArray<LunaTask> {
  const query = options.query?.trim().toLowerCase() ?? "";
  const projectFilter = options.projectId && options.projectId !== "all" ? options.projectId : null;
  const executorFilter =
    options.executorKey && options.executorKey !== "all" ? options.executorKey : null;
  const sort = options.sort ?? "created";

  const filtered = tasks.filter((task) => {
    if (projectFilter === "none" && task.projectId !== undefined) return false;
    if (projectFilter && projectFilter !== "none" && task.projectId !== projectFilter) return false;
    if (executorFilter && executorFilterKey(task.executor) !== executorFilter) return false;
    if (query) {
      const haystack = `${task.title}\n${task.shortId}\n${task.id}\n${task.details}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });

  return [...filtered].sort((left, right) => {
    if (sort === "title") {
      return left.title.localeCompare(right.title, "zh-Hans-CN");
    }
    if (sort === "recent") {
      return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
    }
    return Date.parse(right.createdAt) - Date.parse(left.createdAt);
  });
}

export function formatSingleTaskPrompt(input: {
  readonly task: Pick<LunaTask, "shortId" | "title" | "details" | "attempts">;
  readonly projectTitle?: string | undefined;
  readonly planOnly?: boolean | undefined;
  readonly agentPrompt?: string | undefined;
}): string {
  const parts: Array<string> = [`[任务 #${input.task.shortId}] ${input.task.title}`];
  if (input.projectTitle) {
    parts.push(`关联项目：${input.projectTitle}`);
  }
  if (input.planOnly) {
    parts.push(
      "[只读规划模式：因前置任务尚未完成或已设为规划优先，本次仅分析与制定方案，严禁改动工作区文件。]",
    );
  }
  if (input.agentPrompt?.trim()) {
    parts.push(`## 角色约束\n${input.agentPrompt.trim()}`);
  }
  if (input.task.details.trim()) {
    parts.push(`## 任务详情\n${input.task.details.trim()}`);
  }
  if (input.task.attempts.length > 0) {
    const attemptNotes = input.task.attempts.map(
      (attempt) =>
        `- 第 ${attempt.attemptNumber} 次尝试${attempt.reason?.trim() ? `：${attempt.reason.trim()}` : ""}`,
    );
    parts.push(`## 此前尝试与重做原因（务必引以为戒）\n${attemptNotes.join("\n")}`);
  }
  return parts.join("\n\n");
}
