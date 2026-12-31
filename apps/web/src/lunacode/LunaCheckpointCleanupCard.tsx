import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_CHECKPOINT_REFS_PER_SCOPE,
  DEFAULT_CHECKPOINT_SETTLED_DAYS,
  DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG,
  MAX_CHECKPOINT_REFS_PER_SCOPE,
  MAX_CHECKPOINT_SETTLED_DAYS,
  MIN_CHECKPOINT_REFS_PER_SCOPE,
  MIN_CHECKPOINT_SETTLED_DAYS,
  type LunaCheckpointCleanupConfig,
  type LunaCheckpointCleanupLastRun,
  type LunaCheckpointCleanupUpdateInput,
} from "@t3tools/contracts/lunaCheckpointCleanup";
import { useState } from "react";
import { SettingsGroup } from "~/components/settings/SettingsGroup";
import { useOptionalSettingsScope } from "~/components/settings/SettingsScopeContext";
import { Button } from "~/components/ui/button";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function formatRunTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString();
}

export function LunaCheckpointCleanupCardView(props: {
  readonly config: LunaCheckpointCleanupConfig;
  readonly lastRun: LunaCheckpointCleanupLastRun | null;
  readonly canUpdate: boolean;
  readonly canRunNow: boolean;
  readonly isPending: boolean;
  readonly saving: boolean;
  readonly running: boolean;
  readonly feedback: string | null;
  readonly onSave: (input: LunaCheckpointCleanupUpdateInput) => void;
  readonly onRunNow: () => void;
}) {
  const {
    config,
    lastRun,
    canUpdate,
    canRunNow,
    isPending,
    saving,
    running,
    feedback,
    onSave,
    onRunNow,
  } = props;
  const [draft, setDraft] = useState<LunaCheckpointCleanupConfig | null>(null);
  const [lastDays, setLastDays] = useState<number>(DEFAULT_CHECKPOINT_SETTLED_DAYS);
  const [lastMaxRefs, setLastMaxRefs] = useState<number>(DEFAULT_CHECKPOINT_REFS_PER_SCOPE);
  const effective = draft ?? config;
  const settledEnabled = effective.settledAfterDays !== null;
  const maxRefsEnabled = effective.maxRefsPerScope !== null;
  const displayedDays = effective.settledAfterDays ?? lastDays;
  const displayedMaxRefs = effective.maxRefsPerScope ?? lastMaxRefs;
  const dirty =
    effective.settledAfterDays !== config.settledAfterDays ||
    effective.maxRefsPerScope !== config.maxRefsPerScope;
  const controlsDisabled = !canUpdate || saving || isPending;

  const updateDraft = (next: LunaCheckpointCleanupConfig) => {
    setDraft(next);
  };

  const handleSave = () => {
    if (!canUpdate || saving) return;
    onSave({
      settledAfterDays: effective.settledAfterDays,
      maxRefsPerScope: effective.maxRefsPerScope,
    });
    setDraft(null);
  };

  const handleResetDefaults = () => {
    if (!canUpdate || saving) return;
    setLastDays(DEFAULT_CHECKPOINT_SETTLED_DAYS);
    setLastMaxRefs(DEFAULT_CHECKPOINT_REFS_PER_SCOPE);
    setDraft(null);
    onSave({
      settledAfterDays: DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG.settledAfterDays,
      maxRefsPerScope: DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG.maxRefsPerScope,
    });
  };

  return (
    <SettingsGroup>
      <div className="space-y-3 p-4 text-xs">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5">
            <div className="text-sm font-medium text-foreground">Git 快照 Ref 自动回收</div>
            <p className="text-muted-foreground">
              定期清理 <span className="font-mono text-foreground">refs/t3/*</span>{" "}
              历史快照引用，避免长期仓库持续膨胀及污染{" "}
              <span className="font-mono text-foreground">git log --all</span>。
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={controlsDisabled}
              onClick={handleResetDefaults}
            >
              恢复默认
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!canRunNow || running || isPending}
              onClick={onRunNow}
            >
              {running ? "清理中..." : "立即清理"}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={controlsDisabled || !dirty}
              onClick={handleSave}
            >
              {saving ? "保存中..." : "保存策略"}
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-2 rounded-md border border-border/70 p-3">
            <label className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
              <input
                type="checkbox"
                checked={settledEnabled}
                disabled={controlsDisabled}
                onChange={(event) => {
                  if (event.target.checked) {
                    updateDraft({
                      ...effective,
                      settledAfterDays: lastDays,
                    });
                  } else {
                    if (effective.settledAfterDays !== null) {
                      setLastDays(effective.settledAfterDays);
                    }
                    updateDraft({
                      ...effective,
                      settledAfterDays: null,
                    });
                  }
                }}
              />
              <span>回收已沉淀 / 归档线程的历史快照</span>
            </label>
            <label className="block space-y-1">
              <span className="block text-muted-foreground">
                超过天数（{MIN_CHECKPOINT_SETTLED_DAYS}-{MAX_CHECKPOINT_SETTLED_DAYS} 天）
              </span>
              <input
                type="number"
                aria-label="已沉淀或归档线程快照保留天数"
                min={MIN_CHECKPOINT_SETTLED_DAYS}
                max={MAX_CHECKPOINT_SETTLED_DAYS}
                disabled={controlsDisabled || !settledEnabled}
                value={displayedDays}
                onChange={(event) => {
                  const nextDays = clampInt(
                    event.target.value,
                    MIN_CHECKPOINT_SETTLED_DAYS,
                    MAX_CHECKPOINT_SETTLED_DAYS,
                    DEFAULT_CHECKPOINT_SETTLED_DAYS,
                  );
                  setLastDays(nextDays);
                  updateDraft({ ...effective, settledAfterDays: nextDays });
                }}
                className="h-8 w-full rounded-md border border-border bg-background px-2.5 font-mono text-xs text-foreground outline-none focus:border-ring tabular-nums disabled:opacity-50"
              />
            </label>
          </div>

          <div className="space-y-2 rounded-md border border-border/70 p-3">
            <label className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
              <input
                type="checkbox"
                checked={maxRefsEnabled}
                disabled={controlsDisabled}
                onChange={(event) => {
                  if (event.target.checked) {
                    updateDraft({
                      ...effective,
                      maxRefsPerScope: lastMaxRefs,
                    });
                  } else {
                    if (effective.maxRefsPerScope !== null) {
                      setLastMaxRefs(effective.maxRefsPerScope);
                    }
                    updateDraft({
                      ...effective,
                      maxRefsPerScope: null,
                    });
                  }
                }}
              />
              <span>限制单个作用域保留的最大快照数</span>
            </label>
            <label className="block space-y-1">
              <span className="block text-muted-foreground">
                保留上限（{MIN_CHECKPOINT_REFS_PER_SCOPE}-{MAX_CHECKPOINT_REFS_PER_SCOPE} 个）
              </span>
              <input
                type="number"
                aria-label="单个作用域最大快照数量"
                min={MIN_CHECKPOINT_REFS_PER_SCOPE}
                max={MAX_CHECKPOINT_REFS_PER_SCOPE}
                disabled={controlsDisabled || !maxRefsEnabled}
                value={displayedMaxRefs}
                onChange={(event) => {
                  const nextMax = clampInt(
                    event.target.value,
                    MIN_CHECKPOINT_REFS_PER_SCOPE,
                    MAX_CHECKPOINT_REFS_PER_SCOPE,
                    DEFAULT_CHECKPOINT_REFS_PER_SCOPE,
                  );
                  setLastMaxRefs(nextMax);
                  updateDraft({ ...effective, maxRefsPerScope: nextMax });
                }}
                className="h-8 w-full rounded-md border border-border bg-background px-2.5 font-mono text-xs text-foreground outline-none focus:border-ring tabular-nums disabled:opacity-50"
              />
            </label>
          </div>
        </div>

        {lastRun ? (
          <div className="rounded-md border border-border/70 bg-muted/25 px-3 py-2 text-2xs text-muted-foreground tabular-nums">
            <div className="font-medium text-foreground">
              最近回收：{formatRunTime(lastRun.finishedAt)}
            </div>
            <div className="mt-0.5">
              已移除 {lastRun.removedRefs} 个 ref（沉淀过期 {lastRun.removedBySettledExpiry} /
              超出上限 {lastRun.removedByScopeLimit}）· 更新记录 {lastRun.updatedCheckpoints} 条 ·
              扫描仓库 {lastRun.scannedRepositories} 个
            </div>
          </div>
        ) : null}

        {feedback ? <p className="text-foreground">{feedback}</p> : null}

        <p className="text-2xs text-muted-foreground">
          兼容与安全说明：配置独立保存在{" "}
          <span className="font-mono text-foreground">lunacode/checkpoint-cleanup.json</span>
          ，不修改官方数据库结构或枚举。仅删除 Git 快照 ref 并将对应记录标记为{" "}
          <span className="font-mono text-foreground">missing</span>
          （保留时间线文件摘要与纯对话回滚）；绝不清理用户分支 reflog 或执行{" "}
          <span className="font-mono text-foreground">git gc --prune=now</span>
          ，磁盘体积由 Git 按默认宽限期自然回收。
        </p>
      </div>
    </SettingsGroup>
  );
}

function LunaCheckpointCleanupCardConnected(props: { readonly environmentId: EnvironmentId }) {
  const { environmentId } = props;
  const query = useEnvironmentQuery(
    serverEnvironment.lunaCheckpointCleanup({ environmentId, input: {} }),
  );
  const canUpdate = useAtomValue(
    serverEnvironment.updateLunaCheckpointCleanup.permissionAtom(environmentId),
  );
  const canRunNow = useAtomValue(
    serverEnvironment.runLunaCheckpointCleanupNow.permissionAtom(environmentId),
  );
  const updateCommand = useAtomCommand(serverEnvironment.updateLunaCheckpointCleanup, {
    label: "update luna checkpoint cleanup",
    reportFailure: false,
  });
  const runNowCommand = useAtomCommand(serverEnvironment.runLunaCheckpointCleanupNow, {
    label: "run luna checkpoint cleanup now",
    reportFailure: false,
  });
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const handleSave = (input: LunaCheckpointCleanupUpdateInput) => {
    if (saving) return;
    setSaving(true);
    setFeedback(null);
    void updateCommand({ environmentId, input }).then((result) => {
      setSaving(false);
      setFeedback(
        result._tag === "Success"
          ? "已保存 Git 快照回收策略。"
          : "保存快照回收策略失败，请确认设备已连接且具备设置权限。",
      );
    });
  };

  const handleRunNow = () => {
    if (running) return;
    setRunning(true);
    setFeedback(null);
    void runNowCommand({ environmentId, input: {} }).then((result) => {
      setRunning(false);
      if (result._tag === "Success") {
        const summary = result.value.lastRun;
        setFeedback(
          `已完成扫描（${summary.scannedRepositories} 个仓库），移除 ${summary.removedRefs} 个快照 ref。`,
        );
        return;
      }
      setFeedback("立即清理失败，请确认设备已连接且具备设置权限。");
    });
  };

  return (
    <LunaCheckpointCleanupCardView
      config={query.data?.config ?? DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG}
      lastRun={query.data?.lastRun ?? null}
      canUpdate={canUpdate}
      canRunNow={canRunNow}
      isPending={query.isPending}
      saving={saving}
      running={running}
      feedback={feedback}
      onSave={handleSave}
      onRunNow={handleRunNow}
    />
  );
}

export function LunaCheckpointCleanupCard() {
  const settingsScope = useOptionalSettingsScope();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = settingsScope?.environment?.environmentId ?? primaryEnvironmentId;
  if (!environmentId || typeof serverEnvironment.lunaCheckpointCleanup !== "function") {
    return null;
  }
  return <LunaCheckpointCleanupCardConnected environmentId={environmentId} />;
}
