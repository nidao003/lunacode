import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_LUNA_TOKEN_POLICY_SETTINGS,
  type LunaAutoNamingMode,
  type LunaDefaultReasoningEffortOverride,
  type LunaSubagentCacheTtl,
  type LunaTokenPolicySettings,
  type LunaTokenPolicyUpdateInput,
  type LunaTokenPreset,
  lunaTokenPresetDefaults,
} from "@t3tools/contracts/lunaTokenPolicy";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { useState } from "react";
import { SettingsGroup } from "~/components/settings/SettingsGroup";
import { useOptionalSettingsScope } from "~/components/settings/SettingsScopeContext";
import { Button } from "~/components/ui/button";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { useTextGenerationTargets } from "~/textGenerators";

interface PresetMeta {
  readonly preset: LunaTokenPreset;
  readonly title: string;
  readonly summary: string;
}

const PRESET_CARDS: ReadonlyArray<PresetMeta> = [
  {
    preset: "eco",
    title: "省流模式 (Eco · 默认)",
    summary: "关闭输入建议、强制 ToolSearch 与 Codex 延迟代理、子进程固定 5m 缓存、本地零费命名",
  },
  {
    preset: "balanced",
    title: "均衡模式 (Balanced)",
    summary: "关闭输入建议、Claude 保留 ToolSearch 与 5m 子进程缓存、命名走 AI 合并、原版推理档",
  },
  {
    preset: "upstream",
    title: "上游兼容 (Upstream)",
    summary:
      "恢复上游默认行为：开启提示词建议、关闭强制 ToolSearch 与子进程 5m 限制、子进程继承 TTL",
  },
];

const OPERATION_ROWS: ReadonlyArray<{
  readonly key: "naming" | "commit" | "pullRequest" | "dictation";
  readonly title: string;
  readonly hint: string;
}> = [
  { key: "naming", title: "线程 / 分支命名", hint: "新建会话标题与自动 worktree 分支命名" },
  { key: "commit", title: "提交信息生成", hint: "Git commit 摘要生成" },
  { key: "pullRequest", title: "PR 文案生成", hint: "Pull Request 标题与描述" },
  { key: "dictation", title: "语音听写后处理", hint: "语音转写文本纠错与润色" },
];

function serializeModelSelection(selection: ModelSelection | null | undefined): string {
  if (!selection) return "";
  return JSON.stringify({ instanceId: selection.instanceId, model: selection.model });
}

function parseModelSelection(value: string): ModelSelection | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as { instanceId?: string; model?: string };
    if (typeof parsed.instanceId === "string" && typeof parsed.model === "string") {
      return {
        instanceId: parsed.instanceId as ModelSelection["instanceId"],
        model: parsed.model,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function listAvailableModelOptions(providers: ReadonlyArray<ServerProvider>): ReadonlyArray<{
  readonly value: string;
  readonly label: string;
}> {
  const options: Array<{ readonly value: string; readonly label: string }> = [];
  for (const provider of providers) {
    if (!provider.enabled) continue;
    for (const model of provider.models) {
      if (model.supportsTextGeneration === false) continue;
      options.push({
        value: serializeModelSelection({
          instanceId: provider.instanceId,
          model: model.slug,
        }),
        label: `${provider.displayName} / ${model.name || model.slug}`,
      });
    }
  }
  return options;
}

function OperationOverridesTable(props: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly effective: LunaTokenPolicySettings;
  readonly saving: boolean;
  readonly onUpdate: (input: LunaTokenPolicyUpdateInput, feedback: string) => void;
}) {
  const options = listAvailableModelOptions(props.providers);

  return (
    <div className="space-y-2 border-t border-border/60 pt-3">
      <div>
        <div className="text-xs font-medium text-foreground">分操作轻量模型矩阵</div>
        <p className="mt-0.5 text-2xs text-muted-foreground">
          为后台元数据与摘要任务指定独立低价模型（如 Haiku / Flash），不影响主对话模型。
        </p>
      </div>

      <div className="space-y-2">
        {OPERATION_ROWS.map((row) => {
          const current = props.effective.operationModelOverrides[row.key] ?? null;
          const currentValue = serializeModelSelection(current);
          const hasMissingOption =
            currentValue !== "" && !options.some((opt) => opt.value === currentValue);
          return (
            <div
              key={row.key}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/20 px-3 py-2"
            >
              <div className="min-w-0 flex-1">
                <div className="font-medium text-foreground">{row.title}</div>
                <div className="text-2xs text-muted-foreground">{row.hint}</div>
              </div>
              <select
                aria-label={`${row.title}模型覆盖`}
                disabled={props.saving}
                value={currentValue}
                onChange={(event) => {
                  const parsed = parseModelSelection(event.target.value);
                  props.onUpdate(
                    {
                      operationModelOverrides: {
                        [row.key]: parsed,
                      },
                    },
                    parsed
                      ? `已将「${row.title}」固定为 ${parsed.model}。`
                      : `已将「${row.title}」恢复跟随默认模型。`,
                  );
                }}
                className="h-7 max-w-60 rounded-md border border-border bg-background px-2 font-mono text-2xs text-foreground outline-none focus:border-ring"
              >
                <option value="">跟随默认模型</option>
                {hasMissingOption && current ? (
                  <option value={currentValue}>
                    {current.instanceId} / {current.model}
                  </option>
                ) : null}
                {options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function LunaTokenGovernancePanelView(props: {
  readonly effective: LunaTokenPolicySettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly isPending: boolean;
  readonly saving: boolean;
  readonly feedback: string | null;
  readonly showOperationOverrides: boolean;
  readonly onUpdate: (input: LunaTokenPolicyUpdateInput, message: string) => void;
}) {
  const { effective, providers, isPending, saving, feedback, showOperationOverrides } = props;
  const presetDefaults = lunaTokenPresetDefaults(effective.preset);
  const isCustomized =
    effective.promptSuggestionsEnabled !== presetDefaults.promptSuggestionsEnabled ||
    effective.claudeForceToolSearch !== presetDefaults.claudeForceToolSearch ||
    effective.claudeSubagentCacheTtl !== presetDefaults.claudeSubagentCacheTtl ||
    effective.autoNamingMode !== presetDefaults.autoNamingMode ||
    effective.codexDeferredProxyMcp !== presetDefaults.codexDeferredProxyMcp ||
    effective.defaultReasoningEffortOverride !== presetDefaults.defaultReasoningEffortOverride;
  const persistUpdate = (input: LunaTokenPolicyUpdateInput, message: string) =>
    props.onUpdate(input, message);

  return (
    <SettingsGroup>
      <div className="space-y-4 p-4 text-xs">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-foreground">Token 成本治理中心</span>
              <span className="rounded-full border border-border bg-muted/40 px-2 py-0.5 font-mono text-2xs text-muted-foreground">
                当前档位: {effective.preset}
              </span>
              {isCustomized ? (
                <span className="rounded-full border border-warning/40 bg-warning-surface px-2 py-0.5 text-2xs font-medium text-warning-foreground">
                  已微调
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 text-muted-foreground">
              独立管控后台请求、MCP 工具暴露与子进程缓存写入；配置文件独立落盘，不污染上游同步配置。
            </p>
          </div>
          {isPending ? <span className="text-2xs text-muted-foreground">同步中...</span> : null}
        </div>

        {/* 三档预设卡片 */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {PRESET_CARDS.map((card) => {
            const active = effective.preset === card.preset;
            return (
              <button
                key={card.preset}
                type="button"
                disabled={saving}
                aria-pressed={active}
                onClick={() =>
                  void persistUpdate({ applyPreset: card.preset }, `已切换至「${card.title}」。`)
                }
                className={
                  active
                    ? "rounded-lg border border-primary bg-primary/10 p-3 text-left transition-colors"
                    : "rounded-lg border border-border/70 bg-muted/20 p-3 text-left transition-colors hover:bg-muted/40"
                }
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="font-medium text-foreground">{card.title}</span>
                  {active ? (
                    <span className="rounded-full bg-primary/15 px-1.5 py-0.5 font-mono text-2xs text-primary">
                      已启用
                    </span>
                  ) : null}
                </div>
                <p className="mt-1 text-2xs leading-4 text-muted-foreground">{card.summary}</p>
              </button>
            );
          })}
        </div>

        {/* 后台调用与订阅额度消耗开关 */}
        <div className="space-y-2.5 border-t border-border/60 pt-3">
          <div className="text-xs font-medium text-foreground">后台请求与会话前缀开关</div>

          <div className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-border/60 bg-muted/20 p-2.5">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">
                  AI 提示词建议 (Prompt Suggestions)
                </span>
                <span className="rounded-full border border-warning/40 bg-warning-surface px-2 py-0.5 text-2xs font-medium text-warning-foreground">
                  计入额度
                </span>
              </div>
              <p className="text-2xs text-muted-foreground">
                开启后每轮结束会在后台追加一轮 AI 预测请求并直接计入订阅/API 额度。
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 pt-0.5 font-medium text-foreground">
              <input
                type="checkbox"
                checked={effective.promptSuggestionsEnabled}
                disabled={saving}
                onChange={(event) =>
                  void persistUpdate(
                    { promptSuggestionsEnabled: event.target.checked },
                    event.target.checked
                      ? "已开启 AI 提示词建议。"
                      : "已关闭 AI 提示词建议（省流）。",
                  )
                }
              />
              <span>{effective.promptSuggestionsEnabled ? "开启" : "关闭"}</span>
            </label>
          </div>

          <div className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-border/60 bg-muted/20 p-2.5">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">Claude 强制 ToolSearch 按需加载</span>
                <span className="rounded-full border border-border bg-background px-2 py-0.5 text-2xs text-muted-foreground">
                  下次会话启动生效，保护前缀缓存
                </span>
              </div>
              <p className="text-2xs text-muted-foreground">
                避免全量 MCP Schema 注入提示词前缀，仅按需检索工具定义。
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 pt-0.5 font-medium text-foreground">
              <input
                type="checkbox"
                checked={effective.claudeForceToolSearch}
                disabled={saving}
                onChange={(event) =>
                  void persistUpdate(
                    { claudeForceToolSearch: event.target.checked },
                    "已更新 Claude ToolSearch 策略，将在下次会话启动生效。",
                  )
                }
              />
              <span>{effective.claudeForceToolSearch ? "开启" : "关闭"}</span>
            </label>
          </div>

          <div className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-border/60 bg-muted/20 p-2.5">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">Codex Deferred Proxy MCP</span>
                <span className="rounded-full border border-border bg-background px-2 py-0.5 text-2xs text-muted-foreground">
                  下次会话启动生效，保护前缀缓存
                </span>
              </div>
              <p className="text-2xs text-muted-foreground">
                通过代理延迟暴露 Codex MCP 工具元数据，降低长会话每轮前缀体积。
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 pt-0.5 font-medium text-foreground">
              <input
                type="checkbox"
                checked={effective.codexDeferredProxyMcp}
                disabled={saving}
                onChange={(event) =>
                  void persistUpdate(
                    { codexDeferredProxyMcp: event.target.checked },
                    "已更新 Codex Deferred Proxy 策略，将在下次会话启动生效。",
                  )
                }
              />
              <span>{effective.codexDeferredProxyMcp ? "开启" : "关闭"}</span>
            </label>
          </div>

          {/* 档位选择器行 */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <label className="space-y-1 rounded-md border border-border/60 bg-muted/20 p-2.5">
              <span className="block font-medium text-foreground">Claude 子进程缓存写入档位</span>
              <span className="block text-2xs text-muted-foreground">
                下次会话启动生效，默认 5m 避免短任务 2x 写入溢价
              </span>
              <select
                aria-label="Claude 子进程缓存写入档位"
                disabled={saving}
                value={effective.claudeSubagentCacheTtl}
                onChange={(event) =>
                  void persistUpdate(
                    { claudeSubagentCacheTtl: event.target.value as LunaSubagentCacheTtl },
                    `已更新 Claude 子进程缓存写入档位为 ${event.target.value}。`,
                  )
                }
                className="mt-1 h-7 w-full rounded-md border border-border bg-background px-2 font-mono text-2xs text-foreground outline-none focus:border-ring"
              >
                <option value="5m">5m（省流推荐 · 1.25x 写入）</option>
                <option value="1h">1h（长驻子进程 · 2.0x 写入）</option>
                <option value="inherit">inherit（跟随主会话 TTL）</option>
              </select>
            </label>

            <label className="space-y-1 rounded-md border border-border/60 bg-muted/20 p-2.5">
              <span className="block font-medium text-foreground">自动线程/分支命名策略</span>
              <span className="block text-2xs text-muted-foreground">
                local 使用零模型零耗本地提取；ai-merged 合并为单次轻量调用
              </span>
              <select
                aria-label="自动线程命名策略"
                disabled={saving}
                value={effective.autoNamingMode}
                onChange={(event) =>
                  void persistUpdate(
                    { autoNamingMode: event.target.value as LunaAutoNamingMode },
                    `已更新自动命名策略为 ${event.target.value}。`,
                  )
                }
                className="mt-1 h-7 w-full rounded-md border border-border bg-background px-2 font-mono text-2xs text-foreground outline-none focus:border-ring"
              >
                <option value="local">local（本地提取 · 0 消耗）</option>
                <option value="ai-merged">ai-merged（合并单次 AI 调用）</option>
                <option value="off">off（关闭自动重命名）</option>
              </select>
            </label>

            <label className="space-y-1 rounded-md border border-border/60 bg-muted/20 p-2.5">
              <span className="block font-medium text-foreground">默认推理深度钳制</span>
              <span className="block text-2xs text-muted-foreground">
                未手动选择深度时生效，下次会话启动生效
              </span>
              <select
                aria-label="默认推理深度钳制"
                disabled={saving}
                value={effective.defaultReasoningEffortOverride}
                onChange={(event) =>
                  void persistUpdate(
                    {
                      defaultReasoningEffortOverride: event.target
                        .value as LunaDefaultReasoningEffortOverride,
                    },
                    `已更新默认推理深度策略为 ${event.target.value}。`,
                  )
                }
                className="mt-1 h-7 w-full rounded-md border border-border bg-background px-2 font-mono text-2xs text-foreground outline-none focus:border-ring"
              >
                <option value="medium">medium（默认中等思考深度）</option>
                <option value="off">off（不钳制，保留模型默认）</option>
              </select>
            </label>
          </div>
        </div>

        {showOperationOverrides ? (
          <OperationOverridesTable
            providers={providers}
            effective={effective}
            saving={saving}
            onUpdate={(input, message) => persistUpdate(input, message)}
          />
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
          {feedback ? (
            <p className="text-foreground">{feedback}</p>
          ) : (
            <p className="text-muted-foreground">
              所有策略原子持久化在环境配置目录下，可随时一键切换档位。
            </p>
          )}
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={saving}
            onClick={() => persistUpdate({ applyPreset: "eco" }, "已恢复省流默认预设。")}
          >
            恢复默认预设 (Eco)
          </Button>
        </div>
      </div>
    </SettingsGroup>
  );
}

function EnvironmentProvidersLoaderWithSettings(props: {
  readonly environmentId: EnvironmentId;
  readonly effective: LunaTokenPolicySettings;
  readonly children: (providers: ReadonlyArray<ServerProvider>) => React.ReactNode;
}) {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ?? [];
  const serverSettings =
    useAtomValue(serverEnvironment.settingsValueAtom(props.environmentId)) ??
    DEFAULT_SERVER_SETTINGS;
  const targets = useTextGenerationTargets({
    environmentId: props.environmentId,
    settings: serverSettings,
    providers,
    projectId: null,
    selections: [
      props.effective.operationModelOverrides.naming,
      props.effective.operationModelOverrides.commit,
      props.effective.operationModelOverrides.pullRequest,
      props.effective.operationModelOverrides.dictation,
    ],
  });
  return <>{props.children(targets.providers)}</>;
}

function EnvironmentProvidersLoader(props: {
  readonly environmentId: EnvironmentId;
  readonly effective: LunaTokenPolicySettings;
  readonly hasSettingsAtom: boolean;
  readonly children: (providers: ReadonlyArray<ServerProvider>) => React.ReactNode;
}) {
  if (props.hasSettingsAtom) {
    return (
      <EnvironmentProvidersLoaderWithSettings
        environmentId={props.environmentId}
        effective={props.effective}
      >
        {props.children}
      </EnvironmentProvidersLoaderWithSettings>
    );
  }
  return <EnvironmentProvidersOnlyLoader {...props} />;
}

function EnvironmentProvidersOnlyLoader(props: {
  readonly environmentId: EnvironmentId;
  readonly children: (providers: ReadonlyArray<ServerProvider>) => React.ReactNode;
}) {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ?? [];
  return <>{props.children(providers)}</>;
}

export function LunaTokenGovernancePanel() {
  const scope = useOptionalSettingsScope();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId: EnvironmentId | null =
    scope?.environment?.environmentId ?? primaryEnvironmentId;

  const hasPolicyApi = typeof serverEnvironment.lunaTokenPolicy === "function";
  const hasProvidersAtom = typeof serverEnvironment.providersValueAtom === "function";
  const hasSettingsAtom = typeof serverEnvironment.settingsValueAtom === "function";

  const query = useEnvironmentQuery(
    environmentId && hasPolicyApi
      ? serverEnvironment.lunaTokenPolicy({ environmentId, input: {} })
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
    if (!environmentId || saving) return;
    setSaving(true);
    setFeedback(null);
    const result = await updateCommand({
      environmentId,
      input,
    });
    setSaving(false);
    if (result._tag === "Success") {
      setFeedback(message);
      return;
    }
    setFeedback("保存 Token 治理策略失败，请确认当前环境已连接且拥有设置权限。");
  };

  if (environmentId && hasProvidersAtom) {
    return (
      <EnvironmentProvidersLoader
        environmentId={environmentId}
        effective={effective}
        hasSettingsAtom={hasSettingsAtom}
      >
        {(providers) => (
          <LunaTokenGovernancePanelView
            effective={effective}
            providers={providers}
            isPending={query.isPending}
            saving={saving}
            feedback={feedback}
            showOperationOverrides
            onUpdate={(input, message) => void persistUpdate(input, message)}
          />
        )}
      </EnvironmentProvidersLoader>
    );
  }

  return (
    <LunaTokenGovernancePanelView
      effective={effective}
      providers={[]}
      isPending={query.isPending}
      saving={saving}
      feedback={feedback}
      showOperationOverrides={false}
      onUpdate={(input, message) => void persistUpdate(input, message)}
    />
  );
}
