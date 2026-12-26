import { ProjectId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { type LunaTask, LunaTaskId } from "@t3tools/contracts/lunaTasks";
import { describe, expect, it } from "vite-plus/test";
import {
  checkTaskDependencies,
  checkTaskStart,
  checkTaskTransition,
  filterAndSortLunaTasks,
  formatSingleTaskPrompt,
  unfinishedDependencies,
} from "./lunaTasks.ts";

function makeTask(id: string, overrides?: Partial<LunaTask>): LunaTask {
  return {
    id: LunaTaskId.make(id),
    shortId: id.slice(0, 6),
    title: TrimmedNonEmptyString.make(`任务 ${id}`),
    details: "",
    status: "pending",
    projectId: ProjectId.make("proj-1"),
    executor: { kind: "unassigned" },
    dependsOn: [],
    launchMode: "execute",
    workspaceMode: "worktree",
    attempts: [],
    createdAt: "2026-12-04T01:00:00.000Z",
    updatedAt: "2026-12-04T01:00:00.000Z",
    ...overrides,
  };
}

describe("lunaTasks", () => {
  it("detects self, missing, direct and transitive dependency cycles", () => {
    const a = makeTask("task-a", { dependsOn: [LunaTaskId.make("task-b")] });
    const b = makeTask("task-b");
    const c = makeTask("task-c", { dependsOn: [LunaTaskId.make("task-a")] });
    const map = new Map<string, LunaTask>([
      [a.id, a],
      [b.id, b],
      [c.id, c],
    ]);

    expect(checkTaskDependencies(map, "task-b", [LunaTaskId.make("task-b")])).toContain("自己");
    expect(checkTaskDependencies(map, "task-b", [LunaTaskId.make("missing")])).toContain("不存在");
    expect(checkTaskDependencies(map, "task-b", [LunaTaskId.make("task-c")])).toContain("循环依赖");
    expect(checkTaskDependencies(map, "task-d", [LunaTaskId.make("task-c")])).toBeNull();
  });

  it("forces planOnly when starting with unfinished dependencies and blocks missing project", () => {
    const depPending = makeTask("dep-1", { status: "running" });
    const depDone = makeTask("dep-2", { status: "done" });
    const taskBlocked = makeTask("t-1", {
      dependsOn: [LunaTaskId.make("dep-1"), LunaTaskId.make("dep-2")],
    });
    const noProject = makeTask("t-2", { projectId: undefined });
    const map = new Map<string, LunaTask>([
      [depPending.id, depPending],
      [depDone.id, depDone],
      [taskBlocked.id, taskBlocked],
      [noProject.id, noProject],
    ]);

    expect(unfinishedDependencies(taskBlocked, map).map((d) => d.id)).toEqual(["dep-1"]);
    expect(checkTaskStart(taskBlocked, map)).toEqual({
      ok: true,
      planOnly: true,
      unfinishedCount: 1,
    });
    expect(checkTaskStart(noProject, map)).toEqual({
      ok: false,
      reason: "请先为任务选择关联项目后再启动。",
    });
  });

  it("enforces strict lifecycle transitions including redo and reopen", () => {
    const pending = makeTask("t-1", { status: "pending" });
    expect(checkTaskTransition(pending, "submit").ok).toBe(false);
    expect(checkTaskTransition(pending, "accept").ok).toBe(false);
    expect(checkTaskTransition(pending, "cancel")).toEqual({ ok: true, nextStatus: "abandoned" });

    const cancelledWithThread = makeTask("t-2", {
      status: "abandoned",
      threadId: "thread-9" as LunaTask["threadId"],
    });
    expect(checkTaskTransition(cancelledWithThread, "reopen")).toEqual({
      ok: true,
      nextStatus: "review",
    });

    const running = makeTask("t-3", { status: "running" });
    expect(checkTaskTransition(running, "submit")).toEqual({ ok: true, nextStatus: "review" });
    expect(checkTaskTransition(running, "redo")).toEqual({ ok: true, nextStatus: "pending" });
  });

  it("filters by query/project/executor and builds prompt with previous attempts", () => {
    const t1 = makeTask("alpha1", {
      title: TrimmedNonEmptyString.make("修复登录态"),
      executor: { kind: "squad", squadId: "fix-squad" as LunaTask["id"] },
      createdAt: "2026-12-04T02:00:00.000Z",
    });
    const t2 = makeTask("beta22", {
      title: TrimmedNonEmptyString.make("重构缓存层"),
      projectId: ProjectId.make("proj-2"),
      attempts: [
        { attemptNumber: 1, reason: "漏掉并发测试", createdAt: "2026-12-04T00:00:00.000Z" },
      ],
    });
    const list = filterAndSortLunaTasks([t1, t2], {
      query: "beta",
      projectId: "proj-2",
    });
    expect(list.map((t) => t.id)).toEqual(["beta22"]);

    const squadFiltered = filterAndSortLunaTasks([t1, t2], { executorKey: "squad:fix-squad" });
    expect(squadFiltered.map((t) => t.id)).toEqual(["alpha1"]);

    const prompt = formatSingleTaskPrompt({ task: t2, projectTitle: "Lunacode", planOnly: true });
    expect(prompt).toContain("只读规划模式");
    expect(prompt).toContain("第 1 次尝试：漏掉并发测试");
  });
});
