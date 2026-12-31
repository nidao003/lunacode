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
  type LunaCheckpointCleanupUpdateInput,
} from "@t3tools/contracts/lunaCheckpointCleanup";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { ThemedSwitch } from "../components/ui/ThemedSwitch";
import { SettingsSection } from "../features/settings/components/SettingsSection";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";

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

function LunaMobileCheckpointCleanupCardConnected(props: {
  readonly environmentId: EnvironmentId;
}) {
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

  const serverConfig = query.data?.config ?? DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG;
  const lastRun = query.data?.lastRun ?? null;
  const [draft, setDraft] = useState<LunaCheckpointCleanupConfig | null>(null);
  const [lastDays, setLastDays] = useState<number>(DEFAULT_CHECKPOINT_SETTLED_DAYS);
  const [lastMaxRefs, setLastMaxRefs] = useState<number>(DEFAULT_CHECKPOINT_REFS_PER_SCOPE);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const effective = draft ?? serverConfig;
  const settledEnabled = effective.settledAfterDays !== null;
  const maxRefsEnabled = effective.maxRefsPerScope !== null;
  const dirty =
    effective.settledAfterDays !== serverConfig.settledAfterDays ||
    effective.maxRefsPerScope !== serverConfig.maxRefsPerScope;
  const controlsDisabled = !canUpdate || saving;

  const persistUpdate = async (input: LunaCheckpointCleanupUpdateInput, message: string) => {
    if (!canUpdate || saving) return;
    setSaving(true);
    setFeedback(null);
    const result = await updateCommand({ environmentId, input });
    setSaving(false);
    if (result._tag === "Success") {
      setDraft(null);
      setFeedback(message);
      return;
    }
    setFeedback("保存快照回收策略失败，请确认设备已连接且具备设置权限。");
  };

  const handleRunNow = async () => {
    if (!canRunNow || running) return;
    setRunning(true);
    setFeedback(null);
    const result = await runNowCommand({ environmentId, input: {} });
    setRunning(false);
    if (result._tag === "Success") {
      const summary = result.value.lastRun;
      setFeedback(
        `已完成扫描（${summary.scannedRepositories} 个仓库），移除 ${summary.removedRefs} 个快照 ref。`,
      );
      return;
    }
    setFeedback("立即清理失败，请确认设备已连接且具备设置权限。");
  };

  return (
    <SettingsSection
      title="LunaCode · Git 快照 Ref 自动回收"
      footer="配置独立保存在 lunacode/checkpoint-cleanup.json，不修改官方数据库结构或枚举。仅删除 Git 快照 ref 并标记记录为 missing，绝不清理用户 reflog 或执行 git gc --prune=now。"
    >
      <View className="gap-3.5 p-4">
        <View className="gap-2.5">
          <View className="flex-row items-center justify-between gap-3">
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-sm font-t3-medium text-foreground">
                回收已沉淀 / 归档线程的历史快照
              </Text>
              <Text className="text-xs text-foreground-muted">保留时间线文件摘要与纯对话回滚</Text>
            </View>
            <ThemedSwitch
              accessibilityLabel="回收已沉淀或归档线程的历史快照"
              disabled={controlsDisabled}
              value={settledEnabled}
              onValueChange={(enabled) => {
                if (enabled) {
                  setDraft({ ...effective, settledAfterDays: lastDays });
                } else {
                  if (effective.settledAfterDays !== null) {
                    setLastDays(effective.settledAfterDays);
                  }
                  setDraft({ ...effective, settledAfterDays: null });
                }
              }}
            />
          </View>
          <View className="gap-1">
            <Text className="text-2xs text-foreground-muted">
              超过天数（{MIN_CHECKPOINT_SETTLED_DAYS}-{MAX_CHECKPOINT_SETTLED_DAYS}）
            </Text>
            <TextInput
              keyboardType="number-pad"
              editable={!controlsDisabled && settledEnabled}
              value={String(effective.settledAfterDays ?? lastDays)}
              onChangeText={(value) => {
                const nextDays = clampInt(
                  value,
                  MIN_CHECKPOINT_SETTLED_DAYS,
                  MAX_CHECKPOINT_SETTLED_DAYS,
                  DEFAULT_CHECKPOINT_SETTLED_DAYS,
                );
                setLastDays(nextDays);
                setDraft({ ...effective, settledAfterDays: nextDays });
              }}
              className="rounded-xl border border-border-subtle bg-input px-3 py-2 font-mono text-xs text-foreground"
            />
          </View>
        </View>

        <View className="gap-2.5 border-t border-border-subtle pt-3">
          <View className="flex-row items-center justify-between gap-3">
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-sm font-t3-medium text-foreground">
                限制单个作用域保留的最大快照数
              </Text>
              <Text className="text-xs text-foreground-muted">活跃线程仅保留最新 N 个 ordinal</Text>
            </View>
            <ThemedSwitch
              accessibilityLabel="限制单个作用域保留的最大快照数"
              disabled={controlsDisabled}
              value={maxRefsEnabled}
              onValueChange={(enabled) => {
                if (enabled) {
                  setDraft({ ...effective, maxRefsPerScope: lastMaxRefs });
                } else {
                  if (effective.maxRefsPerScope !== null) {
                    setLastMaxRefs(effective.maxRefsPerScope);
                  }
                  setDraft({ ...effective, maxRefsPerScope: null });
                }
              }}
            />
          </View>
          <View className="gap-1">
            <Text className="text-2xs text-foreground-muted">
              保留上限（{MIN_CHECKPOINT_REFS_PER_SCOPE}-{MAX_CHECKPOINT_REFS_PER_SCOPE}）
            </Text>
            <TextInput
              keyboardType="number-pad"
              editable={!controlsDisabled && maxRefsEnabled}
              value={String(effective.maxRefsPerScope ?? lastMaxRefs)}
              onChangeText={(value) => {
                const nextMax = clampInt(
                  value,
                  MIN_CHECKPOINT_REFS_PER_SCOPE,
                  MAX_CHECKPOINT_REFS_PER_SCOPE,
                  DEFAULT_CHECKPOINT_REFS_PER_SCOPE,
                );
                setLastMaxRefs(nextMax);
                setDraft({ ...effective, maxRefsPerScope: nextMax });
              }}
              className="rounded-xl border border-border-subtle bg-input px-3 py-2 font-mono text-xs text-foreground"
            />
          </View>
        </View>

        <View className="flex-row flex-wrap gap-2 border-t border-border-subtle pt-3">
          <Pressable
            accessibilityRole="button"
            disabled={controlsDisabled || !dirty}
            onPress={() =>
              void persistUpdate(
                {
                  settledAfterDays: effective.settledAfterDays,
                  maxRefsPerScope: effective.maxRefsPerScope,
                },
                "已保存 Git 快照回收策略。",
              )
            }
            className="rounded-full bg-primary px-3.5 py-2 active:opacity-80 disabled:opacity-45"
          >
            <Text className="text-xs font-t3-medium text-primary-foreground">
              {saving ? "保存中..." : "保存策略"}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={!canRunNow || running}
            onPress={() => void handleRunNow()}
            className="rounded-full border border-border-subtle bg-card px-3.5 py-2 active:opacity-80 disabled:opacity-45"
          >
            <Text className="text-xs font-t3-medium text-foreground">
              {running ? "清理中..." : "立即清理"}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={controlsDisabled}
            onPress={() => {
              setLastDays(DEFAULT_CHECKPOINT_SETTLED_DAYS);
              setLastMaxRefs(DEFAULT_CHECKPOINT_REFS_PER_SCOPE);
              void persistUpdate(
                {
                  settledAfterDays: DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG.settledAfterDays,
                  maxRefsPerScope: DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG.maxRefsPerScope,
                },
                "已恢复默认快照回收策略。",
              );
            }}
            className="rounded-full bg-subtle px-3.5 py-2 active:opacity-80 disabled:opacity-45"
          >
            <Text className="text-xs font-t3-medium text-foreground-muted">恢复默认</Text>
          </Pressable>
        </View>

        {lastRun ? (
          <View className="gap-0.5 rounded-xl border border-border-subtle bg-subtle/40 px-3 py-2">
            <Text className="text-2xs font-t3-medium text-foreground">
              最近回收：{formatRunTime(lastRun.finishedAt)}
            </Text>
            <Text className="text-2xs text-foreground-muted tabular-nums">
              移除 {lastRun.removedRefs} 个 ref（沉淀过期 {lastRun.removedBySettledExpiry} /
              超出上限 {lastRun.removedByScopeLimit}）· 更新记录 {lastRun.updatedCheckpoints} 条 ·
              扫描仓库 {lastRun.scannedRepositories} 个
            </Text>
          </View>
        ) : null}

        {feedback ? (
          <View className="rounded-xl border border-border-subtle bg-card px-3 py-2">
            <Text className="text-xs text-foreground">{feedback}</Text>
          </View>
        ) : null}
      </View>
    </SettingsSection>
  );
}

export function LunaMobileCheckpointCleanupCard(props: {
  readonly environmentId: EnvironmentId | null;
}) {
  if (!props.environmentId || typeof serverEnvironment.lunaCheckpointCleanup !== "function") {
    return null;
  }
  return <LunaMobileCheckpointCleanupCardConnected environmentId={props.environmentId} />;
}
