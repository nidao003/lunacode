import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isLunaDiscussionMemberThreadId } from "@t3tools/shared/lunaDiscussion";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { resolveThreadLastVisitedAt } from "../../components/Sidebar.logic";

export interface OverviewThreadItem {
  readonly thread: EnvironmentThreadShell;
  readonly threadRef: ScopedThreadRef;
  readonly threadKey: string;
  readonly projectName: string;
  readonly status: ThreadListStatus;
}

export interface OverviewThreadsClassification {
  readonly waiting: ReadonlyArray<OverviewThreadItem>;
  readonly running: ReadonlyArray<OverviewThreadItem>;
  readonly unread: ReadonlyArray<OverviewThreadItem>;
  readonly counts: {
    readonly waiting: number;
    readonly running: number;
    readonly unread: number;
  };
}

export interface UpcomingScheduledTaskItem {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly timeZone: string | undefined;
  readonly task: ScheduledTask;
  readonly projectName: string | null;
}

const WAITING_STATUS_PRIORITY: Record<string, number> = {
  approval: 0,
  input: 1,
  request: 2,
};

function compareTimestampDesc(left: string, right: string): number {
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  if (!Number.isNaN(leftMs) && !Number.isNaN(rightMs) && leftMs !== rightMs) {
    return rightMs - leftMs;
  }
  return right.localeCompare(left);
}

export function classifyOverviewThreads(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  projects: ReadonlyArray<EnvironmentProject>,
  localLastVisitedByThreadKey?: Readonly<Record<string, string | undefined>>,
): OverviewThreadsClassification {
  const projectMap = new Map<string, string>();
  for (const project of projects) {
    projectMap.set(`${project.environmentId}:${project.id}`, project.title);
  }

  const waiting: Array<OverviewThreadItem> = [];
  const running: Array<OverviewThreadItem> = [];
  const unread: Array<OverviewThreadItem> = [];

  for (const thread of threads) {
    if (
      thread.deletedAt !== null ||
      thread.archivedAt !== null ||
      isLunaDiscussionMemberThreadId(thread.id)
    ) {
      continue;
    }

    const threadRef = scopeThreadRef(thread.environmentId, thread.id);
    const threadKey = scopedThreadKey(threadRef);
    const lastVisitedAt = resolveThreadLastVisitedAt(
      thread.lastVisitedAt,
      localLastVisitedByThreadKey?.[threadKey] ?? localLastVisitedByThreadKey?.[thread.id],
    );
    const status = resolveThreadListStatus({ ...thread, pendingGuestMessageCount: 0 });
    const projectName =
      projectMap.get(`${thread.environmentId}:${thread.projectId}`) ?? "未关联项目";

    const item: OverviewThreadItem = {
      thread,
      threadRef,
      threadKey,
      projectName,
      status,
    };

    if (status === "approval" || status === "input" || status === "request") {
      waiting.push(item);
      continue;
    }

    if (status === "preparing" || status === "working") {
      running.push(item);
      continue;
    }

    const isSubagentChild =
      thread.delegatedFrom !== null || thread.lineage.relationshipToParent === "subagent";
    if (!isSubagentChild && hasUnseenCompletion({ ...thread, lastVisitedAt })) {
      unread.push(item);
    }
  }

  waiting.sort((left, right) => {
    const priorityDiff =
      (WAITING_STATUS_PRIORITY[left.status] ?? 9) - (WAITING_STATUS_PRIORITY[right.status] ?? 9);
    if (priorityDiff !== 0) return priorityDiff;
    return compareTimestampDesc(left.thread.updatedAt, right.thread.updatedAt);
  });

  running.sort((left, right) =>
    compareTimestampDesc(left.thread.updatedAt, right.thread.updatedAt),
  );
  unread.sort((left, right) =>
    compareTimestampDesc(
      left.thread.latestRun?.completedAt ?? left.thread.updatedAt,
      right.thread.latestRun?.completedAt ?? right.thread.updatedAt,
    ),
  );

  return {
    waiting,
    running,
    unread,
    counts: {
      waiting: waiting.length,
      running: running.length,
      unread: unread.length,
    },
  };
}

export function selectUpcomingScheduledTasks(
  sources: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly environmentLabel: string;
    readonly timeZone?: string | undefined;
    readonly tasks: ReadonlyArray<ScheduledTask>;
  }>,
  projectsByEnvAndId?: ReadonlyMap<string, ProjectId | string>,
): ReadonlyArray<UpcomingScheduledTaskItem> {
  const items: Array<UpcomingScheduledTaskItem> = [];
  for (const source of sources) {
    for (const task of source.tasks) {
      if (!task.enabled) continue;
      items.push({
        environmentId: source.environmentId,
        environmentLabel: source.environmentLabel,
        timeZone: source.timeZone,
        task,
        projectName: projectsByEnvAndId?.get(`${source.environmentId}:${task.projectId}`) ?? null,
      });
    }
  }

  return items.toSorted((left, right) => {
    const leftAt = left.task.nextRunAt ? Date.parse(left.task.nextRunAt) : Number.POSITIVE_INFINITY;
    const rightAt = right.task.nextRunAt
      ? Date.parse(right.task.nextRunAt)
      : Number.POSITIVE_INFINITY;
    if (leftAt !== rightAt) return leftAt - rightAt;
    return left.task.title.localeCompare(right.task.title);
  });
}
