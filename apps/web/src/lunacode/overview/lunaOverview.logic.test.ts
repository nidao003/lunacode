import {
  EnvironmentId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";
import { classifyOverviewThreads, selectUpcomingScheduledTasks } from "./lunaOverview.logic";

const ENV_ID = EnvironmentId.make("env-local");
const PROJ_ID = ProjectId.make("proj-1");

function makeThread(
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    environmentId: ENV_ID,
    connectionPhase: "connected",
    id: ThreadId.make(id),
    projectId: PROJ_ID,
    title: id,
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: { relationshipToParent: "root", rootThreadId: ThreadId.make(id) },
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    workflowRun: null,
    activeProviderThreadId: null,
    latestRun: null,
    runtime: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: "2026-12-04T09:00:00.000Z",
    updatedAt: "2026-12-04T10:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    deletedAt: null,
    ...overrides,
  } as EnvironmentThreadShell;
}

describe("lunaOverview.logic", () => {
  it("classifies waiting, running and unread completed threads preserving approval priority", () => {
    const projects = [
      {
        environmentId: ENV_ID,
        id: PROJ_ID,
        title: TrimmedNonEmptyString.make("lunacode"),
        workspaceRoot: TrimmedNonEmptyString.make("/repo"),
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-12-04T00:00:00.000Z",
        updatedAt: "2026-12-04T00:00:00.000Z",
      },
    ] as ReadonlyArray<EnvironmentProject>;

    const approvalThread = makeThread("t-approval", {
      hasPendingApprovals: true,
      updatedAt: "2026-12-04T10:00:00.000Z",
    });
    const inputThread = makeThread("t-input", {
      hasPendingUserInput: true,
      updatedAt: "2026-12-04T11:00:00.000Z",
    });
    const workingThread = makeThread("t-working", {
      runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
      updatedAt: "2026-12-04T11:30:00.000Z",
    });
    const unreadThread = makeThread("t-unread", {
      lastVisitedAt: "2026-12-04T09:00:00.000Z",
      latestRun: {
        status: "completed",
        completedAt: "2026-12-04T10:30:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
    });
    const readThread = makeThread("t-read", {
      lastVisitedAt: "2026-12-04T11:00:00.000Z",
      latestRun: {
        status: "completed",
        completedAt: "2026-12-04T10:30:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
    });
    const subagentUnread = makeThread("t-subagent", {
      lineage: {
        relationshipToParent: "subagent",
        parentThreadId: ThreadId.make("t-working"),
        rootThreadId: ThreadId.make("t-working"),
      },
      lastVisitedAt: "2026-12-04T09:00:00.000Z",
      latestRun: {
        status: "completed",
        completedAt: "2026-12-04T10:30:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
    });

    const result = classifyOverviewThreads(
      [inputThread, approvalThread, workingThread, unreadThread, readThread, subagentUnread],
      projects,
    );

    expect(result.counts).toEqual({ waiting: 2, running: 1, unread: 1 });
    expect(result.waiting.map((item) => item.thread.id)).toEqual(["t-approval", "t-input"]);
    expect(result.running.map((item) => item.thread.id)).toEqual(["t-working"]);
    expect(result.unread.map((item) => item.thread.id)).toEqual(["t-unread"]);
    expect(result.waiting[0]?.projectName).toBe("lunacode");
  });

  it("filters enabled scheduled tasks and sorts by nextRunAt ascending", () => {
    const t1 = {
      id: ScheduledTaskId.make("s1"),
      projectId: PROJ_ID,
      title: "Later task",
      enabled: true,
      nextRunAt: "2026-12-04T15:00:00.000Z",
    } as ScheduledTask;
    const t2 = {
      id: ScheduledTaskId.make("s2"),
      projectId: PROJ_ID,
      title: "Soon task",
      enabled: true,
      nextRunAt: "2026-12-04T12:30:00.000Z",
    } as ScheduledTask;
    const disabled = {
      id: ScheduledTaskId.make("s3"),
      projectId: PROJ_ID,
      title: "Disabled",
      enabled: false,
      nextRunAt: "2026-12-04T12:05:00.000Z",
    } as ScheduledTask;

    const upcoming = selectUpcomingScheduledTasks([
      {
        environmentId: ENV_ID,
        environmentLabel: "Local",
        timeZone: "Asia/Shanghai",
        tasks: [t1, disabled, t2],
      },
    ]);
    expect(upcoming.map((item) => item.task.id)).toEqual(["s2", "s1"]);
  });
});
