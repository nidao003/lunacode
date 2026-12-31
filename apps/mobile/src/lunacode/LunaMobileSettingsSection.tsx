import { useAtomValue } from "@effect/atom-react";
import { DEFAULT_COMPACT_TEMPLATE_TEXT } from "@t3tools/client-runtime/lunacode/preferences";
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
import { Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { ThemedSwitch } from "../components/ui/ThemedSwitch";
import { SettingsSection } from "../features/settings/components/SettingsSection";
import { useEnvironments } from "../state/environments";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { useLunaMobilePreferences } from "./useLunaMobilePreferences";
import { LunaMobileCheckpointCleanupCard } from "./LunaMobileCheckpointCleanupCard";
import { LunaMobileDeskCard } from "./desk/LunaMobileDeskCard";
import { LunaMobileTokenGovernanceCard } from "./LunaMobileTokenGovernanceCard";

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function MobileRuleNumericFields(props: {
  readonly rule: LunaAutoCompactionRule;
  readonly onChange: (next: LunaAutoCompactionRule) => void;
}) {
  const { rule, onChange } = props;
  return (
    <View className="gap-2.5">
      <View className="flex-row gap-2.5">
        <View className="flex-1 gap-1">
          <Text className="text-2xs text-foreground-muted">触发占比 (%)</Text>
          <TextInput
            keyboardType="number-pad"
            value={String(rule.thresholdPercent)}
            onChangeText={(value) =>
              onChange({
                ...rule,
                thresholdPercent: clampInt(value, 30, 98, 80),
              })
            }
            className="rounded-xl border border-border-subtle bg-input px-3 py-2 font-mono text-xs text-foreground"
          />
        </View>
        <View className="flex-1 gap-1">
          <Text className="text-2xs text-foreground-muted">绝对上限 (K tokens)</Text>
          <TextInput
            keyboardType="number-pad"
            value={String(Math.round(rule.thresholdTokens / 1000))}
            onChangeText={(value) =>
              onChange({
                ...rule,
                thresholdTokens: clampInt(value, 50, 2000, 350) * 1000,
              })
            }
            className="rounded-xl border border-border-subtle bg-input px-3 py-2 font-mono text-xs text-foreground"
          />
        </View>
      </View>

      <View className="flex-row gap-2.5">
        <View className="flex-1 gap-1">
          <Text className="text-2xs text-foreground-muted">熔断上限 (次)</Text>
          <TextInput
            keyboardType="number-pad"
            value={String(rule.maxConsecutiveFailsafe)}
            onChangeText={(value) =>
              onChange({
                ...rule,
                maxConsecutiveFailsafe: clampInt(value, 1, 10, 2),
              })
            }
            className="rounded-xl border border-border-subtle bg-input px-3 py-2 font-mono text-xs text-foreground"
          />
        </View>
        <View className="flex-1 gap-1">
          <Text className="text-2xs text-foreground-muted">最低降幅 (%)</Text>
          <TextInput
            keyboardType="number-pad"
            value={String(rule.minGainPercent)}
            onChangeText={(value) =>
              onChange({
                ...rule,
                minGainPercent: clampInt(value, 1, 50, 10),
              })
            }
            className="rounded-xl border border-border-subtle bg-input px-3 py-2 font-mono text-xs text-foreground"
          />
        </View>
        <View className="flex-1 gap-1">
          <Text className="text-2xs text-foreground-muted">新窗预警 (次)</Text>
          <TextInput
            keyboardType="number-pad"
            value={String(rule.degradationWarningCompactions)}
            onChangeText={(value) =>
              onChange({
                ...rule,
                degradationWarningCompactions: clampInt(value, 1, 10, 2),
              })
            }
            className="rounded-xl border border-border-subtle bg-input px-3 py-2 font-mono text-xs text-foreground"
          />
        </View>
      </View>
    </View>
  );
}

function MobileDriverOverridesList(props: {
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
    <View className="gap-2.5 border-t border-border-subtle pt-3">
      <Text className="text-xs font-t3-medium text-foreground">
        按 CLI 单独覆盖（支持 /compact 的 CLI）
      </Text>
      {driverEntries.map((entry) => {
        const driverRule = resolveLunaAutoCompactionForDriver(effective, entry.driver);
        return (
          <View
            key={entry.driver}
            className="gap-2.5 rounded-xl border border-border-subtle bg-subtle/40 p-3"
          >
            <View className="flex-row items-center justify-between gap-2">
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-xs font-t3-medium text-foreground">
                  {entry.displayName} ({entry.driver})
                </Text>
                <Text className="font-mono text-2xs text-foreground-muted">
                  {entry.hasOverride ? "独立配置" : "跟随全局"} ·{" "}
                  {driverRule.enabled ? "已开启" : "已关闭"} · {driverRule.thresholdPercent}% /{" "}
                  {Math.round(driverRule.thresholdTokens / 1000)}K
                </Text>
              </View>
              {entry.hasOverride ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={saving}
                  onPress={() => {
                    const next = withLunaAutoCompactionDriverOverride(
                      effective,
                      entry.driver,
                      null,
                    );
                    onDraftChange(next);
                    void onPersistConfig(next, `${entry.displayName} 已恢复跟随全局默认。`);
                  }}
                  className="rounded-full bg-subtle px-2.5 py-1 active:opacity-75 disabled:opacity-45"
                >
                  <Text className="text-2xs font-t3-medium text-foreground-muted">恢复全局</Text>
                </Pressable>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  disabled={saving}
                  onPress={() =>
                    onDraftChange(
                      withLunaAutoCompactionDriverOverride(effective, entry.driver, driverRule),
                    )
                  }
                  className="rounded-full border border-border-subtle bg-card px-2.5 py-1 active:opacity-75 disabled:opacity-45"
                >
                  <Text className="text-2xs font-t3-medium text-foreground">单独配置</Text>
                </Pressable>
              )}
            </View>

            {entry.hasOverride ? (
              <View className="gap-2.5 border-t border-border-subtle pt-2.5">
                <View className="flex-row items-center justify-between gap-3">
                  <Text className="min-w-0 flex-1 text-xs font-t3-medium text-foreground">
                    为 {entry.displayName} 启用自动压缩
                  </Text>
                  <ThemedSwitch
                    accessibilityLabel={`启用 ${entry.displayName} 自动上下文压缩`}
                    disabled={saving}
                    value={driverRule.enabled}
                    onValueChange={(enabled) => {
                      const next = withLunaAutoCompactionDriverOverride(effective, entry.driver, {
                        ...driverRule,
                        enabled,
                      });
                      onDraftChange(next);
                      void onPersistConfig(
                        next,
                        enabled
                          ? `已为 ${entry.displayName} 开启自动压缩。`
                          : `已为 ${entry.displayName} 关闭自动压缩。`,
                      );
                    }}
                  />
                </View>

                <MobileRuleNumericFields
                  rule={driverRule}
                  onChange={(nextRule) =>
                    onDraftChange(
                      withLunaAutoCompactionDriverOverride(effective, entry.driver, nextRule),
                    )
                  }
                />

                <View className="flex-row items-center gap-2">
                  <Pressable
                    accessibilityRole="button"
                    disabled={saving}
                    onPress={() =>
                      void onPersistConfig(effective, `已保存 ${entry.displayName} 自动压缩策略。`)
                    }
                    className="rounded-full bg-secondary px-3 py-1 active:opacity-75 disabled:opacity-45"
                  >
                    <Text className="text-2xs font-t3-medium text-foreground">保存此 CLI</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

export function LunaMobileSettingsSection() {
  const [preferences, updatePreferences] = useLunaMobilePreferences();
  const { environments } = useEnvironments();
  const connectedEnv =
    environments.find((env) => env.connection.phase === "connected") ?? environments[0] ?? null;
  const environmentId = connectedEnv?.environmentId ?? null;
  const hasAutoCompactionApi = typeof serverEnvironment.lunaAutoCompaction === "function";
  const hasProvidersAtom = typeof serverEnvironment.providersValueAtom === "function";
  const autoCompactionQuery = useEnvironmentQuery(
    environmentId && hasAutoCompactionApi
      ? serverEnvironment.lunaAutoCompaction({ environmentId, input: {} })
      : null,
  );
  const saveAutoCompaction = useAtomCommand(serverEnvironment.saveLunaAutoCompaction, {
    label: "save luna auto compaction",
    reportFailure: false,
  });
  const serverConfig = autoCompactionQuery.data?.config ?? DEFAULT_LUNA_AUTO_COMPACTION_CONFIG;
  const [draft, setDraft] = useState<LunaAutoCompactionConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const effective = draft ?? serverConfig;
  const globalRule = pickLunaAutoCompactionRule(effective);

  const persistAutoCompaction = async (next: LunaAutoCompactionConfig, message: string) => {
    if (!environmentId || saving) return;
    setSaving(true);
    setFeedback(null);
    const result = await saveAutoCompaction({
      environmentId,
      input: { config: next },
    });
    setSaving(false);
    if (result._tag === "Success") {
      setDraft(null);
      setFeedback(message);
      return;
    }
    setFeedback("保存失败，请确认设备已连接且具备设置权限。");
  };

  return (
    <View className="gap-6">
      <LunaMobileTokenGovernanceCard environmentId={environmentId} />
      <LunaMobileCheckpointCleanupCard environmentId={environmentId} />
      {hasAutoCompactionApi ? (
        <SettingsSection
          title="LunaCode · 多 Provider 自动上下文压缩"
          footer="仅在回合完成空闲时派发原生 /compact（支持按 CLI 单独覆盖开关与阈值），不后台调模型总结；超上限自动熔断并推荐一键新窗。"
        >
          <View className="gap-3.5 p-4">
            <View className="flex-row items-center justify-between gap-3">
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-sm font-t3-medium text-foreground">
                  Turn 边界自动触发原生 /compact（全局默认）
                </Text>
                <Text className="text-xs text-foreground-muted">
                  默认关闭；支持下方按 Claude、Codex 等 CLI 分别覆盖
                </Text>
              </View>
              <ThemedSwitch
                accessibilityLabel="启用全局多 Provider 自动上下文压缩"
                disabled={!environmentId || saving}
                value={effective.enabled}
                onValueChange={(enabled) => {
                  const next = { ...effective, enabled };
                  setDraft(next);
                  void persistAutoCompaction(
                    next,
                    enabled ? "已开启全局默认自动上下文压缩。" : "已关闭全局默认自动上下文压缩。",
                  );
                }}
              />
            </View>

            <MobileRuleNumericFields
              rule={globalRule}
              onChange={(nextRule) => setDraft({ ...effective, ...nextRule })}
            />

            <View className="flex-row flex-wrap items-center justify-between gap-2">
              <View className="flex-row items-center gap-2">
                <Pressable
                  accessibilityRole="button"
                  disabled={!environmentId || saving}
                  onPress={() => void persistAutoCompaction(effective, "自动压缩策略已保存。")}
                  className="rounded-full bg-secondary px-3.5 py-1.5 active:opacity-75 disabled:opacity-45"
                >
                  <Text className="text-xs font-t3-medium text-foreground">
                    {saving ? "保存中..." : "保存全部策略"}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={!environmentId || saving}
                  onPress={() => {
                    setDraft(DEFAULT_LUNA_AUTO_COMPACTION_CONFIG);
                    void persistAutoCompaction(
                      DEFAULT_LUNA_AUTO_COMPACTION_CONFIG,
                      "已恢复默认策略。",
                    );
                  }}
                  className="rounded-full bg-subtle px-3 py-1.5 active:opacity-70 disabled:opacity-45"
                >
                  <Text className="text-xs font-t3-medium text-foreground-muted">恢复默认</Text>
                </Pressable>
              </View>
              {feedback ? <Text className="text-2xs text-foreground">{feedback}</Text> : null}
            </View>

            {environmentId && hasProvidersAtom ? (
              <MobileDriverOverridesList
                environmentId={environmentId}
                effective={effective}
                saving={saving}
                onDraftChange={setDraft}
                onPersistConfig={persistAutoCompaction}
              />
            ) : null}
          </View>
        </SettingsSection>
      ) : null}
      <SettingsSection
        title="LunaCode · OpenViking 云端记忆"
        footer="记忆由各 Agent CLI 的 OpenViking 插件提供（自动召回与沉淀）；连接地址、API Key 与召回阈值统一在 ~/.openviking/ovcli.conf 维护。"
      >
        <View className="gap-2 p-4">
          <Text className="text-xs text-foreground-muted">
            LunaCode 不再内置独立客户端，避免同一服务上的参数漂移与重复注入。
          </Text>
        </View>
      </SettingsSection>

      <SettingsSection
        title="LunaCode · 结构化 /compact 保留模板"
        footer="仅用于支持自定义指令的 Claude Code 原生 /compact；Codex 会直接走官方原生压缩协议。"
      >
        <View className="gap-3.5 p-4">
          <View className="flex-row items-center justify-between gap-3">
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-sm font-t3-medium text-foreground">
                点击底栏「压缩」时附带保留模板（限 Claude）
              </Text>
              <Text className="text-xs text-foreground-muted">
                默认关闭，以保持 Claude 原生压缩完整度与推断质量
              </Text>
            </View>
            <ThemedSwitch
              accessibilityLabel="启用自定义 /compact 保留模板"
              value={preferences.compactTemplateEnabled}
              onValueChange={(enabled) =>
                updatePreferences((curr) => ({
                  ...curr,
                  compactTemplateEnabled: enabled,
                }))
              }
            />
          </View>

          <TextInput
            accessibilityLabel="自定义 /compact 保留重点模板"
            multiline
            numberOfLines={3}
            maxLength={300}
            value={preferences.compactTemplateText}
            onChangeText={(value) =>
              updatePreferences((curr) => ({
                ...curr,
                compactTemplateText: value.slice(0, 300),
              }))
            }
            placeholder={DEFAULT_COMPACT_TEMPLATE_TEXT}
            placeholderTextColorClassName="accent-foreground-muted"
            className="min-h-[76px] rounded-xl border border-border-subtle bg-input px-3 py-2 text-xs text-foreground"
            textAlignVertical="top"
          />

          <View className="flex-row items-center justify-between gap-2">
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                updatePreferences((curr) => ({
                  ...curr,
                  compactTemplateText: DEFAULT_COMPACT_TEMPLATE_TEXT,
                }))
              }
              className="rounded-full bg-subtle px-3 py-1.5 active:opacity-70"
            >
              <Text className="text-xs font-t3-medium text-foreground-muted">恢复默认模板</Text>
            </Pressable>
            <Text className="text-2xs tabular-nums text-foreground-tertiary">
              {preferences.compactTemplateText.length}/300
            </Text>
          </View>
        </View>
      </SettingsSection>
      <LunaMobileDeskCard />
    </View>
  );
}
