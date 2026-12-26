import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  GitRefName,
  TrimmedNonEmptyString,
  type EnvironmentId,
} from "@t3tools/contracts/baseSchemas";
import type { LunaAgentPreset, LunaSquad } from "@t3tools/contracts/lunaAgents";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { buildSquadCaptainPrompt, summarizeSquadTopology } from "@t3tools/shared/lunaSquadCompiler";
import { useNavigate } from "@tanstack/react-router";
import { AlertCircleIcon, PlayIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { toastManager } from "../../components/ui/toast";
import { randomUUID } from "~/lib/utils";
import { useProjects } from "../../state/entities";
import { launchThreadCommand } from "../../state/orchestration";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  buildDelegationProviderCandidates,
  evaluateCachedProviderQuota,
} from "../lunaDelegationDialog.logic";

export function LunaSquadLaunchDialog({
  open,
  onOpenChange,
  environmentId,
  squad,
  agents,
  defaultGoal = "",
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly squad: LunaSquad;
  readonly agents: ReadonlyArray<LunaAgentPreset>;
  readonly defaultGoal?: string | undefined;
}) {
  const navigate = useNavigate();
  const projects = useProjects().filter(
    (p) => p.environmentId === environmentId && p.archivedAt == null,
  );
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const [renderNowMs] = useState(() => Date.now());
  const candidates = buildDelegationProviderCandidates(
    providers,
    renderNowMs,
    squad.captainProviderInstanceId ?? null,
  );
  const selectedCaptainCandidate =
    (squad.captainProviderInstanceId
      ? candidates.find((c) => c.provider.instanceId === squad.captainProviderInstanceId)
      : undefined) ??
    candidates.find((c) => c.quota.status !== "exhausted") ??
    candidates[0] ??
    null;
  const resolvedCaptainModel =
    squad.captainModel &&
    selectedCaptainCandidate?.provider.models.some((m) => m.slug === squad.captainModel)
      ? squad.captainModel
      : (selectedCaptainCandidate?.defaultModelSlug ?? "");
  const captainQuota = selectedCaptainCandidate
    ? evaluateCachedProviderQuota(
        selectedCaptainCandidate.provider,
        renderNowMs,
        resolvedCaptainModel || undefined,
      )
    : null;

  const [selectedProjectId, setSelectedProjectId] = useState<string>(() => projects[0]?.id ?? "");
  const [workspaceMode, setWorkspaceMode] = useState<"root" | "worktree">("root");
  const [planFirst, setPlanFirst] = useState(true);
  const [goal, setGoal] = useState(defaultGoal);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canLaunch = useAtomValue(launchThreadCommand.permissionAtom(environmentId));
  const launchThread = useAtomCommand(launchThreadCommand, {
    label: "launch squad captain thread",
    reportFailure: false,
  });

  const activeProject = projects.find((p) => p.id === selectedProjectId) ?? projects[0] ?? null;
  const topology = summarizeSquadTopology(squad);

  const handleLaunch = async () => {
    if (
      launching ||
      !canLaunch ||
      !activeProject ||
      !selectedCaptainCandidate ||
      !resolvedCaptainModel ||
      !goal.trim() ||
      captainQuota?.status === "exhausted"
    ) {
      return;
    }

    setLaunching(true);
    setError(null);
    const agentsById = new Map(agents.map((a) => [a.id, a]));
    const captainPrompt = buildSquadCaptainPrompt({
      squad,
      agentsById,
      userGoal: goal.trim(),
      projectName: activeProject.title,
      planFirst,
    });

    const result = await launchThread({
      environmentId,
      input: {
        commandId: CommandId.make(`web:squad:${randomUUID()}`),
        creationSource: "web",
        projectId: activeProject.id,
        title: TrimmedNonEmptyString.make(`团队 · ${squad.name}`),
        modelSelection: {
          instanceId: ProviderInstanceId.make(selectedCaptainCandidate.provider.instanceId),
          model: resolvedCaptainModel,
        } as ModelSelection,
        runtimeMode: "approval-required",
        interactionMode: "plan",
        workspaceStrategy:
          workspaceMode === "worktree"
            ? { type: "worktree", baseRef: GitRefName.make("HEAD"), startFromOrigin: false }
            : { type: "root" },
        initialMessage: {
          text: captainPrompt,
          attachments: [],
        },
      },
    });
    setLaunching(false);

    if (result._tag === "Failure") {
      setError(isAtomCommandInterrupted(result) ? null : String(squashAtomCommandFailure(result)));
      return;
    }

    toastManager.add({
      type: "success",
      title: `已启动团队「${squad.name}」`,
      description: `只读队长正调度 ${squad.members.length} 位成员协作`,
    });
    onOpenChange(false);
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({ environmentId, threadId: result.value.threadId }),
    });
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !launching && onOpenChange(next)}>
      <DialogPopup className="max-w-lg" data-luna-squad-launch-dialog="true">
        <DialogHeader>
          <DialogTitle>启动团队 · {squad.name}</DialogTitle>
          <DialogDescription>
            会在所选项目创建一条只读队长主会话，由队长通过原生 `delegate_task` 调度团队成员。
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/35 px-3 py-2 text-xs">
              <span className="text-foreground">{topology.summary}</span>
              {captainQuota ? (
                <Badge size="sm" variant={captainQuota.badgeVariant}>
                  {selectedCaptainCandidate?.displayName} · {captainQuota.label}
                </Badge>
              ) : null}
            </div>

            {captainQuota?.status === "exhausted" ? (
              <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" />
                <span>队长指定账号缓存配额已耗尽，请在团队编辑中改选其他可用账号后再启动。</span>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="block text-xs font-medium text-foreground">目标项目</span>
                {projects.length === 0 ? (
                  <p className="text-xs text-muted-foreground">当前环境暂无可用项目</p>
                ) : (
                  <select
                    value={activeProject?.id ?? ""}
                    onChange={(e) => setSelectedProjectId(e.target.value)}
                    disabled={launching}
                    className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
                  >
                    {projects.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.title}
                      </option>
                    ))}
                  </select>
                )}
              </label>

              <label className="block space-y-1">
                <span className="block text-xs font-medium text-foreground">队长工作区</span>
                <select
                  value={workspaceMode}
                  onChange={(e) => setWorkspaceMode(e.target.value as "root" | "worktree")}
                  disabled={launching}
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
                >
                  <option value="root">项目主目录 (root)</option>
                  <option value="worktree">新建隔离 Worktree</option>
                </select>
              </label>
            </div>

            <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3">
              <span className="block text-xs font-medium text-foreground">启动方式</span>
              <label className="flex cursor-pointer items-start gap-2 text-xs">
                <input
                  type="radio"
                  name="luna-squad-plan-mode"
                  checked={planFirst}
                  onChange={() => setPlanFirst(true)}
                  disabled={launching}
                  className="mt-0.5 size-3.5 accent-primary"
                />
                <span>
                  <span className="font-medium text-foreground">先与队长规划（推荐）</span>
                  <span className="block text-2xs text-muted-foreground">
                    队长先只读分析代码并与你确认分工方案，确认后再派发开发成员。
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2 text-xs">
                <input
                  type="radio"
                  name="luna-squad-plan-mode"
                  checked={!planFirst}
                  onChange={() => setPlanFirst(false)}
                  disabled={launching}
                  className="mt-0.5 size-3.5 accent-primary"
                />
                <span>
                  <span className="font-medium text-foreground">直接开始执行</span>
                  <span className="block text-2xs text-muted-foreground">
                    队长直接拆解任务并按规则协调只读调查与开发实现。
                  </span>
                </span>
              </label>
            </div>

            <label className="block space-y-1">
              <span className="block text-xs font-medium text-foreground">任务目标与验收要求</span>
              <textarea
                rows={4}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                disabled={launching}
                placeholder="描述希望团队协同解决的问题、涉及模块及输出标准..."
                className="w-full rounded-md border border-input bg-background p-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
              />
            </label>

            {error ? (
              <p className="text-xs text-destructive-foreground" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button variant="outline" disabled={launching} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            disabled={
              launching ||
              !canLaunch ||
              !activeProject ||
              !selectedCaptainCandidate ||
              !resolvedCaptainModel ||
              !goal.trim() ||
              captainQuota?.status === "exhausted"
            }
            data-luna-squad-confirm-launch="true"
            onClick={() => void handleLaunch()}
          >
            <PlayIcon className="size-3.5" />
            <span>{launching ? "启动中..." : "启动团队会话"}</span>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
