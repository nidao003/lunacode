import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_LUNA_TOKEN_POLICY_SETTINGS,
  type LunaTokenPolicyUpdateInput,
  type LunaTokenPreset,
} from "@t3tools/contracts/lunaTokenPolicy";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { ThemedSwitch } from "../components/ui/ThemedSwitch";
import { SettingsSection } from "../features/settings/components/SettingsSection";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";

const PRESETS: ReadonlyArray<{
  readonly preset: LunaTokenPreset;
  readonly label: string;
  readonly hint: string;
}> = [
  { preset: "eco", label: "省流 (Eco)", hint: "关闭建议 · ToolSearch · 5m · 本地命名" },
  { preset: "balanced", label: "均衡", hint: "关闭建议 · 5m · AI 合并命名" },
  { preset: "upstream", label: "上游兼容", hint: "恢复上游默认行为" },
];

export function LunaMobileTokenGovernanceCard(props: {
  readonly environmentId: EnvironmentId | null;
}) {
  const hasPolicyApi = typeof serverEnvironment.lunaTokenPolicy === "function";
  const query = useEnvironmentQuery(
    props.environmentId && hasPolicyApi
      ? serverEnvironment.lunaTokenPolicy({ environmentId: props.environmentId, input: {} })
      : null,
  );
  const updateCommand = useAtomCommand(serverEnvironment.updateLunaTokenPolicy, {
    label: "update luna token policy",
    reportFailure: false,
  });

  const effective = query.data?.settings ?? DEFAULT_LUNA_TOKEN_POLICY_SETTINGS;
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  if (!hasPolicyApi) {
    return null;
  }

  const persistUpdate = async (input: LunaTokenPolicyUpdateInput, message: string) => {
    if (!props.environmentId || saving) return;
    setSaving(true);
    setFeedback(null);
    const result = await updateCommand({
      environmentId: props.environmentId,
      input,
    });
    setSaving(false);
    if (result._tag === "Success") {
      setFeedback(message);
      return;
    }
    setFeedback("保存 Token 治理策略失败，请确认设备已连接。");
  };

  return (
    <SettingsSection
      title="LunaCode · Token 成本治理中心"
      footer="后台治理策略独立持久化，不污染上游配置；能力与 ToolSearch 改动将在下次会话启动生效以保护前缀缓存。"
    >
      <View className="gap-3.5 p-4">
        <View className="gap-2">
          <Text className="text-xs font-t3-medium text-foreground">档位预设</Text>
          <View className="flex-row flex-wrap gap-2">
            {PRESETS.map((item) => {
              const active = effective.preset === item.preset;
              return (
                <Pressable
                  key={item.preset}
                  accessibilityRole="button"
                  disabled={!props.environmentId || saving}
                  onPress={() =>
                    void persistUpdate({ applyPreset: item.preset }, `已切换至${item.label}。`)
                  }
                  className={
                    active
                      ? "rounded-xl border border-primary bg-primary/10 px-3 py-2 active:opacity-80"
                      : "rounded-xl border border-border-subtle bg-card px-3 py-2 active:opacity-80"
                  }
                >
                  <Text className="text-xs font-t3-bold text-foreground">{item.label}</Text>
                  <Text className="text-2xs text-foreground-muted">{item.hint}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View className="gap-3 border-t border-border-subtle pt-3">
          <View className="flex-row items-center justify-between gap-3">
            <View className="min-w-0 flex-1 gap-0.5">
              <View className="flex-row items-center gap-1.5">
                <Text className="text-sm font-t3-medium text-foreground">AI 提示词建议</Text>
                <View className="rounded-full border border-warning-border bg-warning/10 px-2 py-0.5">
                  <Text className="text-2xs font-t3-medium text-warning-foreground">计入额度</Text>
                </View>
              </View>
              <Text className="text-xs text-foreground-muted">
                开启后每轮结束会追加 AI 预测调用并计入订阅或 API 额度
              </Text>
            </View>
            <ThemedSwitch
              accessibilityLabel="启用 AI 提示词建议"
              disabled={!props.environmentId || saving}
              value={effective.promptSuggestionsEnabled}
              onValueChange={(enabled) =>
                void persistUpdate(
                  { promptSuggestionsEnabled: enabled },
                  enabled ? "已开启提示词建议。" : "已关闭提示词建议。",
                )
              }
            />
          </View>

          <View className="flex-row items-center justify-between gap-3">
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-sm font-t3-medium text-foreground">
                Claude 强制 ToolSearch 按需加载
              </Text>
              <Text className="text-xs text-foreground-muted">下次会话启动生效，保护前缀缓存</Text>
            </View>
            <ThemedSwitch
              accessibilityLabel="Claude 强制 ToolSearch 按需加载"
              disabled={!props.environmentId || saving}
              value={effective.claudeForceToolSearch}
              onValueChange={(enabled) =>
                void persistUpdate(
                  { claudeForceToolSearch: enabled },
                  "已更新 Claude ToolSearch 策略，将在下次会话启动生效。",
                )
              }
            />
          </View>

          <View className="flex-row items-center justify-between gap-3">
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-sm font-t3-medium text-foreground">
                Codex Deferred Proxy MCP
              </Text>
              <Text className="text-xs text-foreground-muted">下次会话启动生效，保护前缀缓存</Text>
            </View>
            <ThemedSwitch
              accessibilityLabel="Codex Deferred Proxy MCP"
              disabled={!props.environmentId || saving}
              value={effective.codexDeferredProxyMcp}
              onValueChange={(enabled) =>
                void persistUpdate(
                  { codexDeferredProxyMcp: enabled },
                  "已更新 Codex Deferred Proxy 策略，将在下次会话启动生效。",
                )
              }
            />
          </View>

          <View className="flex-row items-center justify-between gap-3">
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-sm font-t3-medium text-foreground">
                Claude 子进程 5m 缓存锁定
              </Text>
              <Text className="text-xs text-foreground-muted">
                下次会话启动生效，避免短任务子进程 1h 2x 写入溢价
              </Text>
            </View>
            <ThemedSwitch
              accessibilityLabel="Claude 子进程 5m 缓存锁定"
              disabled={!props.environmentId || saving}
              value={effective.claudeSubagentCacheTtl === "5m"}
              onValueChange={(locked) =>
                void persistUpdate(
                  { claudeSubagentCacheTtl: locked ? "5m" : "inherit" },
                  locked ? "已锁定子进程 5m 缓存。" : "已改为子进程继承主会话 TTL。",
                )
              }
            />
          </View>
        </View>

        {feedback ? (
          <View className="rounded-xl border border-border-subtle bg-card px-3 py-2">
            <Text className="text-xs text-foreground">{feedback}</Text>
          </View>
        ) : null}
      </View>
    </SettingsSection>
  );
}
