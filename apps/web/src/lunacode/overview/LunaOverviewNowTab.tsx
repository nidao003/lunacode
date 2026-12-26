import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { Link } from "@tanstack/react-router";
import type { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useLocale, useMessages } from "gt-react";
import { ArrowUpRightIcon, CheckCircle2Icon, Clock3Icon, InboxIcon, PlayIcon } from "lucide-react";
import { useState } from "react";

import { scheduleLabel } from "../../components/settings/scheduledTasksSettings.logic";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import { usePrimarySettings } from "../../hooks/useSettings";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { useUiStateStore } from "../../uiStateStore";
import { cn } from "~/lib/utils";
import { LunaOverviewApprovalRow } from "./LunaOverviewApprovalRow";
import { classifyOverviewThreads, selectUpcomingScheduledTasks } from "./lunaOverview.logic";

type OverviewFilter = "all" | "waiting" | "running" | "upcoming" | "unread";

const overviewScheduledTasksAtom = environmentAtomList(
  "web-overview-scheduled-tasks",
  (environmentId) => serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
);

export function LunaOverviewNowTab() {
  const locale = useLocale();
  const messages = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const [filter, setFilter] = useState<OverviewFilter>("all");
  const [runningTaskKey, setRunningTaskKey] = useState<string | null>(null);

  const threads = useVisibleThreadShells();
  const projects = useProjects();
  const lastVisitedByThreadKey = useUiStateStore((state) => state.threadLastVisitedAtById);
  const { environments } = useEnvironments();

  const connectedEnvs = environments.filter(
    (env) => env.connection.phase === "connected" && env.serverConfig !== null,
  );
  const connectedIds = connectedEnvs.map((env) => env.environmentId);
  const taskQueries = useAtomValue(overviewScheduledTasksAtom(environmentIdsKey(connectedIds)));

  const projectNames = new Map<string, string>(
    projects.map((p) => [`${p.environmentId}:${p.id}`, p.title]),
  );

  const taskSources = connectedEnvs.map((env, index) => {
    const query = taskQueries[index];
    const data = query ? AsyncResult.getOrElse(query, () => null) : null;
    return {
      environmentId: env.environmentId,
      environmentLabel: env.label,
      timeZone: data?.timeZone,
      tasks: data?.tasks ?? [],
    };
  });

  const classified = classifyOverviewThreads(threads, projects, lastVisitedByThreadKey);
  const upcomingTasks = selectUpcomingScheduledTasks(taskSources, projectNames);

  const runScheduledTaskNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "overview run scheduled task",
    reportFailure: false,
  });

  const handleRunNow = async (
    environmentId: (typeof connectedIds)[number],
    taskId: ScheduledTaskId,
    title: string,
  ) => {
    const key = `${environmentId}:${taskId}`;
    if (runningTaskKey !== null) return;
    setRunningTaskKey(key);
    const result = await runScheduledTaskNow({
      environmentId,
      input: { id: taskId },
    });
    setRunningTaskKey(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: `启动定时任务「${title}」失败`,
        description: failure instanceof Error ? failure.message : String(failure),
      });
    } else if (result._tag === "Success") {
      toastManager.add({ type: "success", title: `已触发定时任务「${title}」` });
    }
  };

  const toggleFilter = (target: Exclude<OverviewFilter, "all">) => {
    setFilter((current) => (current === target ? "all" : target));
  };

  const showSection = (section: Exclude<OverviewFilter, "all">) =>
    filter === "all" || filter === section;

  const kpiCards = [
    {
      id: "waiting" as const,
      title: "等我",
      count: classified.counts.waiting,
      emptyText: "没有等你的审批或回复",
      activeText: "需要你拍板或回答",
      highlight: classified.counts.waiting > 0,
    },
    {
      id: "running" as const,
      title: "运行中",
      count: classified.counts.running,
      emptyText: "没有在跑的会话",
      activeText: "当前正在执行",
      highlight: false,
    },
    {
      id: "upcoming" as const,
      title: "接下来",
      count: upcomingTasks.length,
      emptyText: "没有启用的定时安排",
      activeText: "已启用的定时任务",
      highlight: false,
    },
    {
      id: "unread" as const,
      title: "未读完成",
      count: classified.counts.unread,
      emptyText: "都看过了",
      activeText: "新完成等待查阅",
      highlight: false,
    },
  ];

  const isEverythingEmpty =
    classified.waiting.length === 0 &&
    classified.running.length === 0 &&
    upcomingTasks.length === 0 &&
    classified.unread.length === 0;

  return (
    <div className="space-y-6" data-luna-overview-now="true">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {kpiCards.map((card) => {
          const selected = filter === card.id;
          return (
            <button
              key={card.id}
              type="button"
              data-luna-overview-kpi={card.id}
              aria-pressed={selected}
              onClick={() => toggleFilter(card.id)}
              className={cn(
                "flex cursor-pointer flex-col items-start rounded-xl border px-4 py-3 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                selected
                  ? "border-primary/60 bg-primary/8"
                  : card.highlight
                    ? "border-warning/45 bg-warning-surface/35 hover:border-warning/70"
                    : "border-border/70 bg-card/60 hover:bg-card",
              )}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">{card.title}</span>
                {selected ? (
                  <Badge size="sm" variant="secondary">
                    筛选中
                  </Badge>
                ) : null}
              </div>
              <span className="mt-1.5 text-2xl font-semibold text-foreground tabular-nums">
                {card.count}
              </span>
              <span className="mt-1 truncate text-2xs text-muted-foreground">
                {card.count === 0 ? card.emptyText : card.activeText}
              </span>
            </button>
          );
        })}
      </div>

      {isEverythingEmpty && filter === "all" ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border/70 bg-card/40 px-6 py-12 text-center">
          <CheckCircle2Icon className="size-6 text-muted-foreground" />
          <p className="text-sm font-medium text-foreground">一切井然有序，暂时没有待处理事项</p>
          <p className="text-xs text-muted-foreground">
            可以从左侧发起新对话、前往「智能体」编排角色，或配置「定时」任务。
          </p>
        </div>
      ) : null}

      {showSection("waiting") && (classified.waiting.length > 0 || filter === "waiting") ? (
        <section className="space-y-3" data-luna-overview-section="waiting">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-foreground">
              等我处理 ({classified.waiting.length})
            </h2>
          </div>
          {classified.waiting.length === 0 ? (
            <p className="rounded-xl border border-border/60 bg-card/40 px-4 py-6 text-center text-xs text-muted-foreground">
              当前没有需要你审批或回复的会话。
            </p>
          ) : (
            <div className="space-y-2.5">
              {classified.waiting.map((item) => (
                <LunaOverviewApprovalRow key={item.threadKey} item={item} />
              ))}
            </div>
          )}
        </section>
      ) : null}

      {showSection("running") && (classified.running.length > 0 || filter === "running") ? (
        <section className="space-y-3" data-luna-overview-section="running">
          <h2 className="text-sm font-semibold text-foreground">
            运行中 ({classified.running.length})
          </h2>
          {classified.running.length === 0 ? (
            <p className="rounded-xl border border-border/60 bg-card/40 px-4 py-6 text-center text-xs text-muted-foreground">
              暂时没有正在运行的会话。
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {classified.running.map((item) => (
                <div
                  key={item.threadKey}
                  className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-card/60 px-4 py-3"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <Spinner size="xs" />
                      <span className="truncate text-sm font-medium text-foreground">
                        {item.thread.title || "未命名会话"}
                      </span>
                    </div>
                    <p className="truncate text-2xs text-muted-foreground">
                      {item.projectName} · {item.thread.runtime?.providerName ?? "智能体"} ·{" "}
                      {formatRelativeTimeLabel(item.thread.updatedAt, messages)}
                    </p>
                  </div>
                  <Link
                    to="/$environmentId/$threadId"
                    params={buildThreadRouteParams(item.threadRef)}
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
                  >
                    <span>查看</span>
                    <ArrowUpRightIcon className="size-3.5" />
                  </Link>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : null}

      {showSection("upcoming") && (upcomingTasks.length > 0 || filter === "upcoming") ? (
        <section className="space-y-3" data-luna-overview-section="upcoming">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-foreground">
              接下来的定时安排 ({upcomingTasks.length})
            </h2>
            <Link
              to="/settings/scheduled-tasks"
              className="text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              管理定时任务 →
            </Link>
          </div>
          {upcomingTasks.length === 0 ? (
            <p className="rounded-xl border border-border/60 bg-card/40 px-4 py-6 text-center text-xs text-muted-foreground">
              还没有已启用的定时任务。
            </p>
          ) : (
            <div className="space-y-2">
              {upcomingTasks.map((entry) => {
                const key = `${entry.environmentId}:${entry.task.id}`;
                const isRunningThis = runningTaskKey === key;
                return (
                  <div
                    key={key}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-card/60 px-4 py-2.5"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Clock3Icon className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate text-sm font-medium text-foreground">
                          {entry.task.title}
                        </span>
                        {entry.projectName ? (
                          <Badge size="sm" variant="outline">
                            {entry.projectName}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="truncate text-2xs text-muted-foreground">
                        {scheduleLabel(
                          entry.task.schedule,
                          timestampFormat,
                          entry.timeZone,
                          entry.task.nextRunAt,
                          messages,
                          locale,
                        )}
                        {entry.task.nextRunAt
                          ? ` · 下次执行 ${formatDateTimeTimestamp(entry.task.nextRunAt, timestampFormat)}`
                          : ""}
                      </p>
                    </div>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={runningTaskKey !== null}
                      onClick={() =>
                        void handleRunNow(entry.environmentId, entry.task.id, entry.task.title)
                      }
                    >
                      {isRunningThis ? <Spinner size="xs" /> : <PlayIcon className="size-3" />}
                      <span>立即运行</span>
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : null}

      {showSection("unread") && (classified.unread.length > 0 || filter === "unread") ? (
        <section className="space-y-3" data-luna-overview-section="unread">
          <h2 className="text-sm font-semibold text-foreground">
            未读完成 ({classified.unread.length})
          </h2>
          {classified.unread.length === 0 ? (
            <div className="flex items-center justify-center gap-2 rounded-xl border border-border/60 bg-card/40 px-4 py-6 text-xs text-muted-foreground">
              <InboxIcon className="size-4" />
              <span>所有已完成的对话都已经看过了。</span>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {classified.unread.map((item) => (
                <Link
                  key={item.threadKey}
                  to="/$environmentId/$threadId"
                  params={buildThreadRouteParams(item.threadRef)}
                  className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-card/60 px-4 py-3 transition-colors hover:bg-card"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <CheckCircle2Icon className="size-3.5 shrink-0 text-success" />
                      <span className="truncate text-sm font-medium text-foreground">
                        {item.thread.title || "未命名会话"}
                      </span>
                    </div>
                    <p className="truncate text-2xs text-muted-foreground">
                      {item.projectName} · 完成于{" "}
                      {formatRelativeTimeLabel(
                        item.thread.latestRun?.completedAt ?? item.thread.updatedAt,
                        messages,
                      )}
                    </p>
                  </div>
                  <ArrowUpRightIcon className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              ))}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
