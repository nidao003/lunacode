import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_LUNA_AUTO_COMPACTION_CONFIG,
  listCompactableAutoCompactionDrivers,
  type LunaAutoCompactionConfig,
  type LunaAutoCompactionRule,
  pickLunaAutoCompactionRule,
  resolveLunaAutoCompactionForDriver,
  withLunaAutoCompactionDriverOverride,
} from "@t3tools/contracts/lunaAutoCompaction";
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

function LunaAutoCompactionRuleFields(props: {
  readonly rule: LunaAutoCompactionRule;
  readonly onChange: (next: LunaAutoCompactionRule) => void;
}) {
  const { rule, onChange } = props;
  return (
    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
      <label className="space-y-1">
        <span className="block text-muted-foreground">触发占比 (% · 30-98)</span>
        <input
          type="number"
          min={30}
          max={98}
          value={rule.thresholdPercent}
          onChange={(event) =>
            onChange({
              ...rule,
              thresholdPercent: clampInt(event.target.value, 30, 98, 80),
            })
          }
          className="h-8 w-full rounded-md border border-border bg-background px-2.5 font-mono text-xs text-foreground outline-none focus:border-ring tabular-nums"
        />
      </label>

      <label className="space-y-1">
        <span className="block text-muted-foreground">绝对上限 (K tokens · 50-2000)</span>
        <input
          type="number"
          min={50}
          max={2000}
          step={10}
          value={Math.round(rule.thresholdTokens / 1000)}
          onChange={(event) =>
            onChange({
              ...rule,
              thresholdTokens: clampInt(event.target.value, 50, 2000, 350) * 1000,
            })
          }
          className="h-8 w-full rounded-md border border-border bg-background px-2.5 font-mono text-xs text-foreground outline-none focus:border-ring tabular-nums"
        />
      </label>

      <label className="space-y-1">
        <span className="block text-muted-foreground">智商衰减预警阈值 (次 · 1-10)</span>
        <input
          type="number"
          min={1}
          max={10}
          value={rule.degradationWarningCompactions}
          onChange={(event) =>
            onChange({
              ...rule,
              degradationWarningCompactions: clampInt(event.target.value, 1, 10, 2),
            })
          }
          className="h-8 w-full rounded-md border border-border bg-background px-2.5 font-mono text-xs text-foreground outline-none focus:border-ring tabular-nums"
        />
      </label>

      <label className="space-y-1">
        <span className="block text-muted-foreground">最低有效降幅 (% · 防无效循环)</span>
        <input
          type="number"
          min={1}
          max={50}
          value={rule.minGainPercent}
          onChange={(event) =>
            onChange({
              ...rule,
              minGainPercent: clampInt(event.target.value, 1, 50, 10),
            })
          }
          className="h-8 w-full rounded-md border border-border bg-background px-2.5 font-mono text-xs text-foreground outline-none focus:border-ring tabular-nums"
        />
      </label>

      <label className="space-y-1">
        <span className="block text-muted-foreground">连续自动压缩熔断上限 (次 · 1-10)</span>
        <input
          type="number"
          min={1}
          max={10}
          value={rule.maxConsecutiveFailsafe}
          onChange={(event) =>
            onChange({
              ...rule,
              maxConsecutiveFailsafe: clampInt(event.target.value, 1, 10, 2),
            })
          }
          className="h-8 w-full rounded-md border border-border bg-background px-2.5 font-mono text-xs text-foreground outline-none focus:border-ring tabular-nums"
        />
      </label>

      <label className="space-y-1">
        <span className="block text-muted-foreground">最小冷却间隔 (秒 · 10-3600)</span>
        <input
          type="number"
          min={10}
          max={3600}
          step={10}
          value={rule.cooldownSeconds}
          onChange={(event) =>
            onChange({
              ...rule,
              cooldownSeconds: clampInt(event.target.value, 10, 3600, 60),
            })
          }
          className="h-8 w-full rounded-md border border-border bg-background px-2.5 font-mono text-xs text-foreground outline-none focus:border-ring tabular-nums"
        />
      </label>
    </div>
  );
}

function LunaDriverOverridesPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly effective: LunaAutoCompactionConfig;
  readonly saving: boolean;
  readonly onDraftChange: (next: LunaAutoCompactionConfig) => void;
  readonly onPersistConfig: (next: LunaAutoCompactionConfig, message: string) => Promise<void>;
}) {
  const { environmentId, effective, saving, onDraftChange, onPersistConfig } = props;
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? [];
  const driverEntries = listCompactableAutoCompactionDrivers(providers, effective);

  if (driverEntries.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2 border-t border-border/60 pt-3">
      <div>
        <div className="text-xs font-medium text-foreground">
          按 CLI 单独覆盖（支持 /compact 的已启用 CLI）
        </div>
        <p className="mt-0.5 text-2xs text-muted-foreground">
          未单独配置的 CLI 自动跟随上方全局默认；适合只对特定 CLI（如 Codex 或
          Claude）单独调整阈值或开关。
        </p>
      </div>

      <div className="space-y-2">
        {driverEntries.map((entry) => {
          const driverRule = resolveLunaAutoCompactionForDriver(effective, entry.driver);
          const summaryText = `${driverRule.enabled ? "已开启" : "已关闭"} · ${driverRule.thresholdPercent}% / ${Math.round(driverRule.thresholdTokens / 1000)}K · 熔断 ${driverRule.maxConsecutiveFailsafe} 次`;

          return (
            <div
              key={entry.driver}
              className="space-y-2.5 rounded-md border border-border/70 bg-muted/20 p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-foreground">{entry.displayName}</span>
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
                      {entry.driver}
                    </code>
                    <span
                      className={
                        entry.hasOverride
                          ? "rounded border border-primary/35 bg-primary/10 px-1.5 py-0.5 text-3xs font-medium text-primary"
                          : "rounded border border-border/70 bg-background px-1.5 py-0.5 text-3xs text-muted-foreground"
                      }
                    >
                      {entry.hasOverride ? "独立配置" : "跟随全局"}
                    </span>
                    {!entry.installed || !entry.enabled ? (
                      <span className="text-3xs text-muted-foreground">（当前未启用实例）</span>
                    ) : null}
                  </div>
                  <div className="font-mono text-2xs text-muted-foreground tabular-nums">
                    {summaryText}
                  </div>
                </div>

                {entry.hasOverride ? (
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="secondary"
                      disabled={saving}
                      onClick={() =>
                        void onPersistConfig(
                          effective,
                          `已保存 ${entry.displayName} 自动压缩策略。`,
                        )
                      }
                    >
                      保存此 CLI
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      disabled={saving}
                      onClick={() => {
                        const next = withLunaAutoCompactionDriverOverride(
                          effective,
                          entry.driver,
                          null,
                        );
                        onDraftChange(next);
                        void onPersistConfig(next, `${entry.displayName} 已恢复跟随全局默认。`);
                      }}
                    >
                      恢复跟随全局
                    </Button>
                  </div>
                ) : (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={saving}
                    onClick={() =>
                      onDraftChange(
                        withLunaAutoCompactionDriverOverride(effective, entry.driver, driverRule),
                      )
                    }
                  >
                    单独配置
                  </Button>
                )}
              </div>

              {entry.hasOverride ? (
                <div className="space-y-2.5 border-t border-border/50 pt-2.5">
                  <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-foreground">
                    <input
                      type="checkbox"
                      checked={driverRule.enabled}
                      disabled={saving}
                      onChange={(event) => {
                        const next = withLunaAutoCompactionDriverOverride(effective, entry.driver, {
                          ...driverRule,
                          enabled: event.target.checked,
                        });
                        onDraftChange(next);
                        void onPersistConfig(
                          next,
                          event.target.checked
                            ? `已为 ${entry.displayName} 开启自动压缩。`
                            : `已为 ${entry.displayName} 关闭自动压缩。`,
                        );
                      }}
                    />
                    <span>为 {entry.displayName} 启用 Turn 边界自动压缩</span>
                  </label>

                  <LunaAutoCompactionRuleFields
                    rule={driverRule}
                    onChange={(nextRule) =>
                      onDraftChange(
                        withLunaAutoCompactionDriverOverride(effective, entry.driver, nextRule),
                      )
                    }
                  />
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function LunaAutoCompactionSettingsCard() {
  const scope = useOptionalSettingsScope();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId: EnvironmentId | null =
    scope?.environment?.environmentId ?? primaryEnvironmentId;

  const hasAutoCompactionApi = typeof serverEnvironment.lunaAutoCompaction === "function";
  const hasProvidersAtom = typeof serverEnvironment.providersValueAtom === "function";
  const query = useEnvironmentQuery(
    environmentId && hasAutoCompactionApi
      ? serverEnvironment.lunaAutoCompaction({ environmentId, input: {} })
      : null,
  );
  const saveCommand = useAtomCommand(serverEnvironment.saveLunaAutoCompaction, {
    label: "save luna auto compaction",
    reportFailure: false,
  });

  const serverConfig = query.data?.config ?? DEFAULT_LUNA_AUTO_COMPACTION_CONFIG;
  const [draft, setDraft] = useState<LunaAutoCompactionConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const effective = draft ?? serverConfig;
  const globalRule = pickLunaAutoCompactionRule(effective);

  const persistConfig = async (next: LunaAutoCompactionConfig, message: string) => {
    if (!environmentId || saving) return;
    setSaving(true);
    setFeedback(null);
    const result = await saveCommand({
      environmentId,
      input: { config: next },
    });
    setSaving(false);
    if (result._tag === "Success") {
      setDraft(null);
      setFeedback(message);
      return;
    }
    setFeedback("保存自动压缩配置失败，请确认当前环境已连接且拥有设置权限。");
  };

  const handleToggleEnabled = (enabled: boolean) => {
    const next: LunaAutoCompactionConfig = { ...effective, enabled };
    setDraft(next);
    void persistConfig(
      next,
      enabled
        ? "已开启全局默认自动压缩。"
        : "已关闭全局默认自动压缩（已单独开启的 CLI 不受影响）。",
    );
  };

  if (!hasAutoCompactionApi) {
    return null;
  }

  return (
    <SettingsGroup>
      <div className="space-y-3 p-4 text-xs">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="text-sm font-medium text-foreground">
              多 Provider 原生自动上下文压缩（Turn 边界触发）
            </div>
            <p className="mt-0.5 text-muted-foreground">
              支持所有声明 <code className="font-mono">/compact</code> 的
              CLI（Claude、Codex、OpenCode、Pi、Cursor、Kiro、Antigravity
              等）。仅在回合完成空闲时派发原生 <code className="font-mono">/compact</code>
              ，不拦截流量、不后台调模型总结。
            </p>
          </div>
          <label className="flex shrink-0 cursor-pointer items-center gap-2 rounded-md border border-border/70 bg-background px-2.5 py-1.5 font-medium text-foreground">
            <input
              type="checkbox"
              checked={effective.enabled}
              disabled={!environmentId || saving}
              onChange={(event) => handleToggleEnabled(event.target.checked)}
            />
            <span>{effective.enabled ? "全局已开启" : "全局已关闭（默认）"}</span>
          </label>
        </div>

        <LunaAutoCompactionRuleFields
          rule={globalRule}
          onChange={(nextRule) =>
            setDraft({
              ...effective,
              ...nextRule,
            })
          }
        />

        <p className="text-2xs text-muted-foreground">
          双重门槛取更小值：例如 1M 模型配「80%」与「350K」，会在达到 350K
          时提前压缩（防止长窗口注意力退化）；若压缩后降幅低于 {effective.minGainPercent}% 或达到{" "}
          {effective.maxConsecutiveFailsafe} 次上限会自动熔断并推荐一键开新窗。
        </p>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Button
              size="xs"
              variant="secondary"
              disabled={!environmentId || saving}
              onClick={() => void persistConfig(effective, "自动压缩策略已保存。")}
            >
              {saving ? "保存中..." : "保存全部策略"}
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={!environmentId || saving}
              onClick={() => {
                setDraft(DEFAULT_LUNA_AUTO_COMPACTION_CONFIG);
                void persistConfig(
                  DEFAULT_LUNA_AUTO_COMPACTION_CONFIG,
                  "已恢复默认自动压缩策略（含清除按 CLI 覆盖）。",
                );
              }}
            >
              恢复默认
            </Button>
          </div>
          {feedback ? <span className="text-2xs text-foreground">{feedback}</span> : null}
        </div>

        {environmentId && hasProvidersAtom ? (
          <LunaDriverOverridesPanel
            environmentId={environmentId}
            effective={effective}
            saving={saving}
            onDraftChange={setDraft}
            onPersistConfig={persistConfig}
          />
        ) : null}
      </div>
    </SettingsGroup>
  );
}
