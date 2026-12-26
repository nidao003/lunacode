import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { LunaSquad, LunaSquadUpsertInput } from "@t3tools/contracts/lunaAgents";
import { formatFlowSpecJson } from "@t3tools/shared/lunacodeFlowPresets";
import { compileSquadToFlowSpec, summarizeSquadTopology } from "@t3tools/shared/lunaSquadCompiler";
import { createSquadCopySeed } from "@t3tools/shared/lunaSquadTemplates";
import { useNavigate } from "@tanstack/react-router";
import {
  LockIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
  UsersIcon,
  WorkflowIcon,
  WrenchIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { requestConfirmDialog } from "../../confirmDialog";
import { cn } from "~/lib/utils";
import { useProjects, useServerConfigs } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { LunaSquadInlineEditor } from "./LunaSquadInlineEditor";
import { LunaSquadLaunchDialog } from "./LunaSquadLaunchDialog";
import { LunaSquadOverview } from "./LunaSquadOverview";

type SquadsViewMode =
  | { readonly kind: "list" }
  | { readonly kind: "create"; readonly seed?: LunaSquadUpsertInput | undefined }
  | { readonly kind: "edit"; readonly squad: LunaSquad }
  | { readonly kind: "overview"; readonly squadId: string };

export function LunaSquadsView({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const navigate = useNavigate();
  const squadsQuery = useEnvironmentQuery(
    serverEnvironment.lunaSquads({ environmentId, input: {} }),
  );
  const agentsQuery = useEnvironmentQuery(
    serverEnvironment.lunaAgents({ environmentId, input: {} }),
  );
  const serverConfig = useServerConfigs().get(environmentId);
  const workflowsEnabled = serverConfig?.settings.workflowsEnabled === true;
  const projects = useProjects().filter(
    (p) => p.environmentId === environmentId && p.archivedAt == null,
  );

  const canSaveSquad = useAtomValue(serverEnvironment.saveLunaSquad.permissionAtom(environmentId));
  const canDeleteSquad = useAtomValue(
    serverEnvironment.deleteLunaSquad.permissionAtom(environmentId),
  );
  const canSaveWorkflow = useAtomValue(
    serverEnvironment.saveWorkflowDefinition.permissionAtom(environmentId),
  );

  const saveSquad = useAtomCommand(serverEnvironment.saveLunaSquad, {
    label: "save luna squad",
    reportFailure: false,
  });
  const deleteSquad = useAtomCommand(serverEnvironment.deleteLunaSquad, {
    label: "delete luna squad",
    reportFailure: false,
  });
  const saveWorkflowDefinition = useAtomCommand(serverEnvironment.saveWorkflowDefinition, {
    label: "export squad as workflow",
    reportFailure: false,
  });

  const [viewMode, setViewMode] = useState<SquadsViewMode>({ kind: "list" });
  const [filterTab, setFilterTab] = useState<"active" | "archived">("active");
  const [launchSquad, setLaunchSquad] = useState<LunaSquad | null>(null);
  const [exportingId, setExportingId] = useState<string | null>(null);

  const squads = squadsQuery.data?.squads ?? [];
  const agents = agentsQuery.data?.agents ?? [];

  const activeSquads = squads.filter((squad) => squad.archivedAt == null);
  const archivedSquads = squads.filter((squad) => squad.archivedAt != null);
  const shownSquads = filterTab === "archived" ? archivedSquads : activeSquads;

  const handleDelete = async (squad: LunaSquad) => {
    const confirmed = await (requestConfirmDialog(
      `确定删除团队「${squad.name}」？此操作不会影响历史会话或已导出的工作流文件。`,
      { variant: "destructive" },
    ) ?? Promise.resolve(true));
    if (!confirmed) return;

    const result = await deleteSquad({ environmentId, input: { id: squad.id } });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: "删除团队失败",
        description: failure instanceof Error ? failure.message : String(failure),
      });
    } else if (result._tag === "Success") {
      toastManager.add({ type: "success", title: `已删除团队「${squad.name}」` });
      if (viewMode.kind === "overview" && viewMode.squadId === squad.id) {
        setViewMode({ kind: "list" });
      }
    }
  };

  const handleToggleArchive = async (squad: LunaSquad) => {
    const archiving = squad.archivedAt == null;
    const result = await saveSquad({
      environmentId,
      input: {
        ...squad,
        archivedAt: archiving ? new Date().toISOString() : null,
      },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: archiving ? "归档团队失败" : "恢复团队失败",
        description: failure instanceof Error ? failure.message : String(failure),
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: archiving ? `已归档团队「${squad.name}」` : `已恢复团队「${squad.name}」`,
    });
    if (archiving && filterTab === "active") {
      setViewMode({ kind: "list" });
    }
  };

  const handleExportWorkflow = async (squad: LunaSquad) => {
    if (!workflowsEnabled || !canSaveWorkflow || exportingId !== null) return;
    setExportingId(squad.id);
    const agentsById = new Map(agents.map((a) => [a.id, a]));
    const flowSpec = compileSquadToFlowSpec({
      squad,
      agentsById,
      projectPath: projects[0]?.workspaceRoot ?? "default-project",
    });
    const fileName = `${flowSpec.name}.flow.json`;
    const result = await saveWorkflowDefinition({
      environmentId,
      input: {
        name: fileName,
        source: formatFlowSpecJson(flowSpec),
      },
    });
    setExportingId(null);

    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: "导出工作流失败",
        description: failure instanceof Error ? failure.message : String(failure),
      });
      return;
    }

    toastManager.add({
      type: "success",
      title: `已导出为 ${fileName}`,
      description: "可在工作流编排页继续细调节点或人工门。",
    });
    void navigate({
      to: "/workflows",
      search: { env: environmentId, definitions: true, file: fileName },
    });
  };

  const overviewSquad =
    viewMode.kind === "overview"
      ? (squads.find((squad) => squad.id === viewMode.squadId) ?? null)
      : null;

  return (
    <div className="space-y-4" data-luna-squads-view="true">
      {viewMode.kind === "create" ? (
        <LunaSquadInlineEditor
          key={viewMode.seed ? `copy:${viewMode.seed.name}` : "create:default"}
          environmentId={environmentId}
          initialValue={viewMode.seed}
          agents={agents}
          onCancel={() => setViewMode({ kind: "list" })}
          onSaved={(saved) => setViewMode({ kind: "overview", squadId: saved.id })}
        />
      ) : viewMode.kind === "edit" ? (
        <LunaSquadInlineEditor
          key={`edit:${viewMode.squad.id}`}
          environmentId={environmentId}
          initialValue={viewMode.squad}
          agents={agents}
          isEditing
          onCancel={() => setViewMode({ kind: "overview", squadId: viewMode.squad.id })}
          onSaved={(saved) => setViewMode({ kind: "overview", squadId: saved.id })}
        />
      ) : overviewSquad ? (
        <LunaSquadOverview
          squad={overviewSquad}
          agents={agents}
          workflowsEnabled={workflowsEnabled}
          canSaveSquad={canSaveSquad}
          canDeleteSquad={canDeleteSquad}
          canSaveWorkflow={canSaveWorkflow}
          exporting={exportingId === overviewSquad.id}
          onBack={() => setViewMode({ kind: "list" })}
          onLaunch={() => setLaunchSquad(overviewSquad)}
          onEdit={() => setViewMode({ kind: "edit", squad: overviewSquad })}
          onCopy={() => setViewMode({ kind: "create", seed: createSquadCopySeed(overviewSquad) })}
          onExportWorkflow={() => void handleExportWorkflow(overviewSquad)}
          onToggleArchive={() => void handleToggleArchive(overviewSquad)}
          onDelete={() => void handleDelete(overviewSquad)}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <div
                role="tablist"
                aria-label="团队状态筛选"
                className="inline-flex rounded-lg border border-border/70 bg-muted/40 p-0.5 text-xs"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={filterTab === "active"}
                  data-luna-squads-filter="active"
                  onClick={() => setFilterTab("active")}
                  className={cn(
                    "cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors",
                    filterTab === "active"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  活跃 {activeSquads.length}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={filterTab === "archived"}
                  data-luna-squads-filter="archived"
                  onClick={() => setFilterTab("archived")}
                  className={cn(
                    "cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors",
                    filterTab === "archived"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  已归档 {archivedSquads.length}
                </button>
              </div>
              <p className="text-xs text-muted-foreground">
                用一个只读队长串联并行只读分析与串行/隔离开发成员；启动后在真实会话中调度协作。
              </p>
            </div>

            <Button
              size="sm"
              disabled={!canSaveSquad}
              onClick={() => setViewMode({ kind: "create" })}
              data-luna-new-squad-btn="true"
            >
              <PlusIcon className="size-3.5" />
              <span>新建团队</span>
            </Button>
          </div>

          {shownSquads.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border/70 bg-card/40 px-6 py-12 text-center">
              <UsersIcon className="size-6 text-muted-foreground" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-foreground">
                  {filterTab === "archived" ? "暂无已归档团队" : "还没有配置多智能体团队"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {filterTab === "archived"
                    ? "归档后的团队会保留配置历史，可随时恢复使用。"
                    : "已为你备好「队长 / 开发 / 审查」三人默认预设，一键创建或按模型分工定制。"}
                </p>
              </div>
              {filterTab === "active" ? (
                <Button
                  size="sm"
                  disabled={!canSaveSquad}
                  onClick={() => setViewMode({ kind: "create" })}
                >
                  <PlusIcon className="size-3.5" />
                  <span>创建第一个团队</span>
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {shownSquads.map((squad) => {
                const topology = summarizeSquadTopology(squad);
                return (
                  <article
                    key={squad.id}
                    data-luna-squad-card={squad.id}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-border/70 bg-card/65 p-4 transition-colors hover:border-border"
                  >
                    <button
                      type="button"
                      onClick={() => setViewMode({ kind: "overview", squadId: squad.id })}
                      className="cursor-pointer space-y-2.5 text-left"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-0.5">
                          <h3 className="truncate text-sm font-semibold text-foreground">
                            {squad.name}
                          </h3>
                          <p className="truncate font-mono text-3xs text-muted-foreground">
                            {squad.id}.json
                          </p>
                        </div>
                        <Badge size="sm" variant="info">
                          <LockIcon className="size-2.5" />
                          <span>
                            {squad.captainLabel?.trim() || "只读队长"} + {squad.members.length} 成员
                          </span>
                        </Badge>
                      </div>

                      {squad.description ? (
                        <p className="line-clamp-2 text-xs text-muted-foreground">
                          {squad.description}
                        </p>
                      ) : null}

                      <p className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-1.5 text-2xs text-foreground/90">
                        {topology.summary}
                      </p>

                      {squad.members.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {squad.members.map((member) => (
                            <Badge
                              key={member.id}
                              size="sm"
                              variant={member.accessMode === "read-only" ? "outline" : "warning"}
                            >
                              {member.accessMode === "read-only" ? (
                                <LockIcon className="size-2.5" />
                              ) : (
                                <WrenchIcon className="size-2.5" />
                              )}
                              <span>{member.label}</span>
                            </Badge>
                          ))}
                        </div>
                      ) : null}
                    </button>

                    <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-border/50 pt-2.5">
                      {squad.archivedAt == null ? (
                        <Button
                          size="xs"
                          onClick={() => setLaunchSquad(squad)}
                          data-luna-squad-launch={squad.id}
                        >
                          <PlayIcon className="size-3" />
                          <span>启动团队</span>
                        </Button>
                      ) : null}
                      {workflowsEnabled && squad.archivedAt == null ? (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={!canSaveWorkflow || exportingId !== null}
                          onClick={() => void handleExportWorkflow(squad)}
                          data-luna-squad-export-flow={squad.id}
                        >
                          <WorkflowIcon className="size-3" />
                          <span>{exportingId === squad.id ? "导出中..." : "导出为 Workflow"}</span>
                        </Button>
                      ) : null}
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={!canSaveSquad}
                        onClick={() => setViewMode({ kind: "edit", squad })}
                      >
                        <PencilIcon className="size-3" />
                        <span>编辑</span>
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost-destructive"
                        disabled={!canDeleteSquad}
                        onClick={() => void handleDelete(squad)}
                      >
                        <Trash2Icon className="size-3" />
                        <span>删除</span>
                      </Button>
                    </div>
                  </article>
                );
              })}

              {filterTab === "active" && canSaveSquad ? (
                <button
                  type="button"
                  onClick={() => setViewMode({ kind: "create" })}
                  className="flex min-h-36 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border/70 bg-card/30 p-4 text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:bg-card/55 hover:text-foreground"
                >
                  <PlusIcon className="size-5" />
                  <span>+ 新建团队</span>
                </button>
              ) : null}
            </div>
          )}
        </>
      )}

      {launchSquad ? (
        <LunaSquadLaunchDialog
          key={launchSquad.id}
          open={launchSquad !== null}
          onOpenChange={(next) => {
            if (!next) setLaunchSquad(null);
          }}
          environmentId={environmentId}
          squad={launchSquad}
          agents={agents}
        />
      ) : null}
    </div>
  );
}
