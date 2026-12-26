import type { LunaAgentPreset, LunaSquad } from "@t3tools/contracts/lunaAgents";
import {
  DEFAULT_CAPTAIN_LABEL,
  DEFAULT_CAPTAIN_ROLE_SUMMARY,
} from "@t3tools/shared/lunaSquadTemplates";
import { summarizeSquadTopology } from "@t3tools/shared/lunaSquadCompiler";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowLeftIcon,
  BotIcon,
  CopyIcon,
  CrownIcon,
  LockIcon,
  PencilIcon,
  PlayIcon,
  Trash2Icon,
  WorkflowIcon,
  WrenchIcon,
} from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";

export function LunaSquadOverview({
  squad,
  agents,
  workflowsEnabled,
  canSaveSquad,
  canDeleteSquad,
  canSaveWorkflow,
  exporting,
  onBack,
  onLaunch,
  onEdit,
  onCopy,
  onExportWorkflow,
  onToggleArchive,
  onDelete,
}: {
  readonly squad: LunaSquad;
  readonly agents: ReadonlyArray<LunaAgentPreset>;
  readonly workflowsEnabled: boolean;
  readonly canSaveSquad: boolean;
  readonly canDeleteSquad: boolean;
  readonly canSaveWorkflow: boolean;
  readonly exporting: boolean;
  readonly onBack: () => void;
  readonly onLaunch: () => void;
  readonly onEdit: () => void;
  readonly onCopy: () => void;
  readonly onExportWorkflow: () => void;
  readonly onToggleArchive: () => void;
  readonly onDelete: () => void;
}) {
  const topology = summarizeSquadTopology(squad);
  const archived = squad.archivedAt != null;
  const agentsById = new Map(agents.map((a) => [a.id, a]));
  const captainPreset = squad.captainAgentPresetId
    ? agentsById.get(squad.captainAgentPresetId)
    : undefined;

  return (
    <div className="space-y-6" data-luna-squad-overview={squad.id}>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 pb-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Button size="icon-xs" variant="ghost" aria-label="返回团队列表" onClick={onBack}>
              <ArrowLeftIcon className="size-4" />
            </Button>
            <h2 className="text-lg font-semibold text-foreground">{squad.name}</h2>
            {archived ? (
              <Badge size="sm" variant="secondary">
                已归档
              </Badge>
            ) : null}
          </div>
          {squad.description ? (
            <p className="text-xs text-muted-foreground">{squad.description}</p>
          ) : null}
          <p className="font-mono text-3xs text-muted-foreground">{squad.id}.json</p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" disabled={archived} onClick={onLaunch}>
            <PlayIcon className="size-3.5" />
            <span>启动团队</span>
          </Button>
          <Button size="sm" variant="outline" disabled={!canSaveSquad} onClick={onEdit}>
            <PencilIcon className="size-3.5" />
            <span>编辑</span>
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!canSaveSquad}
            onClick={onCopy}
            data-luna-squad-copy="true"
          >
            <CopyIcon className="size-3.5" />
            <span>复制</span>
          </Button>
          {workflowsEnabled ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!canSaveWorkflow || exporting}
              onClick={onExportWorkflow}
            >
              <WorkflowIcon className="size-3.5" />
              <span>{exporting ? "导出中..." : "导出为 Workflow"}</span>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={!canSaveSquad}
            onClick={onToggleArchive}
            data-luna-squad-archive="true"
          >
            {archived ? (
              <ArchiveRestoreIcon className="size-3.5" />
            ) : (
              <ArchiveIcon className="size-3.5" />
            )}
            <span>{archived ? "恢复团队" : "归档"}</span>
          </Button>
          <Button
            size="sm"
            variant="ghost-destructive"
            disabled={!canDeleteSquad}
            onClick={onDelete}
          >
            <Trash2Icon className="size-3.5" />
            <span>删除</span>
          </Button>
        </div>
      </div>

      <div className="rounded-xl border border-border/70 bg-muted/30 px-4 py-3 text-xs text-foreground">
        协作拓扑：<span className="font-medium">{topology.summary}</span>
      </div>

      <section className="space-y-2.5">
        <h3 className="text-xs font-semibold text-foreground">队长</h3>
        <div className="flex items-start gap-3 rounded-xl border border-border/70 bg-card/70 p-3.5">
          <CrownIcon className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-foreground">
                {squad.captainLabel?.trim() || DEFAULT_CAPTAIN_LABEL}
              </span>
              <Badge size="sm" variant="warning">
                <LockIcon className="size-2.5" />
                <span>队长·只读</span>
              </Badge>
              {captainPreset ? (
                <Badge size="sm" variant="outline">
                  档案：{captainPreset.name}
                </Badge>
              ) : null}
              <span className="font-mono text-2xs text-muted-foreground">
                {[squad.captainProviderInstanceId ?? "自动实例", squad.captainModel ?? "默认模型"]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
            <p className="text-2xs text-muted-foreground">
              {squad.captainRoleSummary?.trim() || DEFAULT_CAPTAIN_ROLE_SUMMARY}
            </p>
          </div>
        </div>
      </section>

      <section className="space-y-2.5">
        <h3 className="text-xs font-semibold text-foreground">团队成员 ({squad.members.length})</h3>
        <div className="space-y-2">
          {squad.members.map((member) => {
            const isReadOnly = member.accessMode === "read-only";
            const preset = member.agentPresetId ? agentsById.get(member.agentPresetId) : undefined;
            return (
              <div
                key={member.id}
                className="flex items-start gap-3 rounded-xl border border-border/70 bg-card/70 p-3.5"
              >
                {isReadOnly ? (
                  <BotIcon className="mt-0.5 size-4 shrink-0 text-info-foreground" />
                ) : (
                  <WrenchIcon className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-foreground">{member.label}</span>
                    <Badge size="sm" variant={isReadOnly ? "secondary" : "warning"}>
                      {isReadOnly ? "只读分析" : "开发/测试"}
                    </Badge>
                    {!isReadOnly ? (
                      <Badge size="sm" variant="outline">
                        {(member.isolation ?? "worktree") === "worktree"
                          ? "独立 Worktree"
                          : "共享工作区"}
                      </Badge>
                    ) : null}
                    {preset ? (
                      <Badge size="sm" variant="outline">
                        档案：{preset.name}
                      </Badge>
                    ) : null}
                    <span className="font-mono text-2xs text-muted-foreground">
                      {[member.providerInstanceId ?? "由队长选用", member.model ?? "默认模型"]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </div>
                  {member.instructions.trim() ? (
                    <p className="text-2xs text-muted-foreground">{member.instructions}</p>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {squad.captainInstructions.trim() ? (
        <section className="space-y-1.5">
          <h3 className="text-xs font-semibold text-foreground">发给队长的指令</h3>
          <pre className="whitespace-pre-wrap rounded-xl border border-border/70 bg-card/60 p-3.5 font-sans text-xs text-muted-foreground">
            {squad.captainInstructions}
          </pre>
        </section>
      ) : null}
    </div>
  );
}
