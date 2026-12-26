import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { LunaAgentPreset, LunaSquad } from "@t3tools/contracts/lunaAgents";
import type { LunaTask, LunaTaskTransitionAction } from "@t3tools/contracts/lunaTasks";
import { unfinishedDependencies } from "@t3tools/shared/lunaTasks";
import { Link } from "@tanstack/react-router";
import { AlertTriangleIcon, CheckIcon, ExternalLinkIcon, PlayIcon, SendIcon } from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "../../threadRoutes";
import type { Project } from "../../types";

function formatExecutorLabel(
  task: LunaTask,
  agentsById: ReadonlyMap<string, LunaAgentPreset>,
  squadsById: ReadonlyMap<string, LunaSquad>,
): string {
  if (task.executor.kind === "unassigned") return "未分配执行者";
  if (task.executor.kind === "squad") {
    const squad = squadsById.get(task.executor.squadId);
    return squad ? `团队 · ${squad.name}` : `团队 · ${task.executor.squadId}`;
  }
  const preset = task.executor.agentPresetId ? agentsById.get(task.executor.agentPresetId) : null;
  if (preset) return `智能体 · ${preset.name}`;
  if (task.executor.model) return task.executor.model;
  if (task.executor.providerInstanceId) return `实例 · ${task.executor.providerInstanceId}`;
  return "单智能体";
}

export function LunaTaskCard({
  task,
  environmentId,
  tasksById,
  projectsById,
  agentsById,
  squadsById,
  onOpenDetail,
  onOpenLaunch,
  onTransition,
}: {
  readonly task: LunaTask;
  readonly environmentId: EnvironmentId;
  readonly tasksById: ReadonlyMap<string, LunaTask>;
  readonly projectsById: ReadonlyMap<string, Project>;
  readonly agentsById: ReadonlyMap<string, LunaAgentPreset>;
  readonly squadsById: ReadonlyMap<string, LunaSquad>;
  readonly onOpenDetail: (task: LunaTask) => void;
  readonly onOpenLaunch: (task: LunaTask) => void;
  readonly onTransition: (task: LunaTask, action: LunaTaskTransitionAction) => void;
}) {
  const project = task.projectId ? projectsById.get(task.projectId) : undefined;
  const unfinishedDeps = unfinishedDependencies(task, tasksById);
  const executorLabel = formatExecutorLabel(task, agentsById, squadsById);

  return (
    <article
      data-luna-task-card={task.id}
      className={cn(
        "group rounded-xl border border-border/80 bg-card p-3 transition-colors hover:border-border",
        task.status === "abandoned" && "opacity-75",
      )}
    >
      <button
        type="button"
        onClick={() => onOpenDetail(task)}
        className="block w-full cursor-pointer space-y-2 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
            #{task.shortId}
          </span>
          {project ? (
            <Badge size="sm" variant="outline" className="max-w-[140px]">
              <span className="truncate">{project.title}</span>
            </Badge>
          ) : (
            <Badge size="sm" variant="secondary">
              未绑项目
            </Badge>
          )}
          {task.attempts.length > 0 ? (
            <Badge size="sm" variant="secondary">
              重做 {task.attempts.length}
            </Badge>
          ) : null}
        </div>

        <h3 className="line-clamp-2 text-xs font-semibold leading-snug text-foreground">
          {task.title}
        </h3>

        {task.details.trim() ? (
          <p className="line-clamp-2 text-2xs leading-relaxed text-muted-foreground">
            {task.details.trim()}
          </p>
        ) : null}

        {unfinishedDeps.length > 0 && task.status === "pending" ? (
          <div className="flex items-center gap-1 rounded-md bg-warning/10 px-2 py-1 text-3xs text-warning-foreground">
            <AlertTriangleIcon aria-hidden="true" className="size-3 shrink-0" />
            <span className="truncate">等待 {unfinishedDeps.length} 项前置（先规划）</span>
          </div>
        ) : null}
      </button>

      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/50 pt-2">
        <span className="min-w-0 truncate text-3xs text-muted-foreground">{executorLabel}</span>
        <div className="flex shrink-0 items-center gap-1">
          {task.threadId ? (
            <Link
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams({ environmentId, threadId: task.threadId })}
              aria-label={`打开任务 ${task.title} 会话`}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-border px-1.5 text-3xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <ExternalLinkIcon aria-hidden="true" className="size-3" />
              <span>会话</span>
            </Link>
          ) : null}

          {task.status === "pending" ? (
            <Button size="xs" data-luna-task-start={task.id} onClick={() => onOpenLaunch(task)}>
              <PlayIcon aria-hidden="true" className="size-3" />
              <span>启动</span>
            </Button>
          ) : null}

          {task.status === "running" ? (
            <Button
              size="xs"
              variant="outline"
              data-luna-task-submit={task.id}
              onClick={() => onTransition(task, "submit")}
            >
              <SendIcon aria-hidden="true" className="size-3" />
              <span>提交验收</span>
            </Button>
          ) : null}

          {task.status === "review" ? (
            <Button
              size="xs"
              data-luna-task-accept={task.id}
              onClick={() => onTransition(task, "accept")}
            >
              <CheckIcon aria-hidden="true" className="size-3" />
              <span>验收完成</span>
            </Button>
          ) : null}
        </div>
      </div>
    </article>
  );
}
