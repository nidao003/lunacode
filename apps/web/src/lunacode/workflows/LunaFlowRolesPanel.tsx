import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { LunaAgentPreset } from "@t3tools/contracts/lunaAgents";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { FlowBotRole, FlowSpec } from "@t3tools/contracts/workflowFlow";
import { slugifyAgentId } from "@t3tools/shared/lunaAgentMarkdown";
import { BotIcon, PlusIcon, Trash2Icon } from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import {
  resolveLunaProviderModels,
  resolveLunaVisibleDefaultModelSlug,
  useLunaMergedSettings,
} from "../lunaModelOptions";
import { LunaNativeModelOptionList } from "../LunaModelSelectItems";

const INPUT_CLASS =
  "h-7.5 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/25";
const SELECT_CLASS =
  "h-7.5 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/25";
const TEXTAREA_CLASS =
  "w-full rounded-md border border-input bg-background p-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/25";

export function LunaFlowRolesPanel({
  environmentId,
  spec,
  onChangeSpec,
}: {
  readonly environmentId: EnvironmentId;
  readonly spec: FlowSpec;
  readonly onChangeSpec: (next: FlowSpec) => void;
}) {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? [];
  const settings = useLunaMergedSettings(environmentId);
  const agentsQuery = useEnvironmentQuery(
    serverEnvironment.lunaAgents({ environmentId, input: {} }),
  );
  const savedAgents: ReadonlyArray<LunaAgentPreset> = agentsQuery.data?.agents ?? [];
  const botEntries = Object.entries(spec.bots);

  const patchBot = (botId: string, updater: (role: FlowBotRole) => FlowBotRole) => {
    const existing = spec.bots[botId];
    if (!existing) return;
    onChangeSpec({
      ...spec,
      bots: {
        ...spec.bots,
        [botId]: updater(existing),
      },
    });
  };

  const addBot = () => {
    let idx = botEntries.length + 1;
    let candidate = `bot_${idx}`;
    while (Object.hasOwn(spec.bots, candidate)) {
      idx += 1;
      candidate = `bot_${idx}`;
    }
    const defaultProvider = providers.find((p) => p.enabled && p.models.length > 0);
    const defaultModelSlug =
      resolveLunaVisibleDefaultModelSlug(defaultProvider, settings) ??
      defaultProvider?.models.find((m) => m.isDefault)?.slug ??
      defaultProvider?.models[0]?.slug;
    onChangeSpec({
      ...spec,
      bots: {
        ...spec.bots,
        [candidate]: {
          label: `协作 Bot ${idx}`,
          runtimeMode: "approval-required",
          workspace: "worktree",
          workspaceBaseRef: "HEAD",
          ...(defaultProvider && defaultModelSlug
            ? { providerInstanceId: defaultProvider.instanceId, model: defaultModelSlug }
            : {}),
        },
      },
    });
  };

  const importFromAgentLibrary = (presetId: string) => {
    const preset = savedAgents.find((a) => a.id === presetId);
    if (!preset) return;
    const baseSlug = slugifyAgentId(preset.id, `bot_${botEntries.length + 1}`);
    let candidate: string = baseSlug;
    let suffix = 2;
    while (Object.hasOwn(spec.bots, candidate)) {
      candidate = `${baseSlug}_${suffix}`;
      suffix += 1;
    }
    const isReadOnly = preset.accessMode === "read-only";
    onChangeSpec({
      ...spec,
      bots: {
        ...spec.bots,
        [candidate]: {
          label: preset.name,
          runtimeMode: "approval-required",
          interactionMode: isReadOnly ? "plan" : "default",
          workspace: isReadOnly ? "root" : preset.isolation === "shared" ? "root" : "worktree",
          ...(!isReadOnly && preset.isolation !== "shared" ? { workspaceBaseRef: "HEAD" } : {}),
          ...(preset.providerInstanceId ? { providerInstanceId: preset.providerInstanceId } : {}),
          ...(preset.model ? { model: preset.model } : {}),
          ...(preset.prompt.trim() ? { rolePrompt: preset.prompt.trim() } : {}),
        },
      },
    });
  };

  const removeBot = (botId: string) => {
    const nextBots = { ...spec.bots };
    delete nextBots[botId];
    onChangeSpec({ ...spec, bots: nextBots });
  };

  return (
    <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-auto p-4 sm:p-5">
      <div className="mx-auto w-full max-w-4xl space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-foreground">Bot 角色花名册</h2>
            <p className="text-xs text-muted-foreground">
              为每个专业角色独立指定模型供应商、工作区隔离方式（Worktree/Root）、权限和系统职责描述。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {savedAgents.length > 0 ? (
              <select
                aria-label="从智能体库导入角色"
                value=""
                onChange={(event) => {
                  if (event.target.value) {
                    importFromAgentLibrary(event.target.value);
                  }
                }}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
              >
                <option value="">从智能体库导入...</option>
                {savedAgents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name} ({agent.accessMode === "read-only" ? "只读" : "开发"})
                  </option>
                ))}
              </select>
            ) : null}
            <Button size="sm" variant="outline" onClick={addBot}>
              <PlusIcon />
              <span>新增 Bot 角色</span>
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {botEntries.map(([botId, role]) => {
            const referencedCount = spec.nodes.filter(
              (n) => n.kind === "agent" && n.botId === botId,
            ).length;
            const selectedProvider =
              providers.find((p) => p.instanceId === role.providerInstanceId) ?? null;
            const resolvedModels = resolveLunaProviderModels({
              provider: selectedProvider,
              settings,
              selectedModelSlug: role.model,
            });

            return (
              <section
                key={botId}
                className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3.5"
              >
                <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <BotIcon className="size-4 shrink-0 text-info-foreground" />
                    <span className="truncate font-mono text-xs font-semibold text-foreground">
                      {botId}
                    </span>
                    <Badge size="sm" variant="outline">
                      引用 {referencedCount} 次
                    </Badge>
                  </div>
                  {referencedCount === 0 && botEntries.length > 1 ? (
                    <Button size="xs" variant="ghost-destructive" onClick={() => removeBot(botId)}>
                      <Trash2Icon />
                      <span>移除</span>
                    </Button>
                  ) : null}
                </div>

                <label className="block space-y-1">
                  <span className="block text-xs font-medium text-muted-foreground">
                    角色显示名
                  </span>
                  <input
                    type="text"
                    className={INPUT_CLASS}
                    value={role.label}
                    onChange={(event) =>
                      patchBot(botId, (cur) => ({
                        ...cur,
                        label: event.target.value || botId,
                      }))
                    }
                  />
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <label className="block space-y-1">
                    <span className="block text-xs font-medium text-muted-foreground">
                      Provider
                    </span>
                    <select
                      className={SELECT_CLASS}
                      value={role.providerInstanceId ?? ""}
                      onChange={(event) => {
                        const instId = event.target.value;
                        const found = providers.find((p) => p.instanceId === instId);
                        const firstModelSlug =
                          resolveLunaVisibleDefaultModelSlug(found, settings) ??
                          found?.models.find((m) => m.isDefault)?.slug ??
                          found?.models[0]?.slug;
                        patchBot(botId, (cur) => ({
                          ...cur,
                          ...(instId
                            ? {
                                providerInstanceId: instId,
                                ...(firstModelSlug ? { model: firstModelSlug } : {}),
                              }
                            : { providerInstanceId: undefined, model: undefined }),
                        }));
                      }}
                    >
                      <option value="">默认 Provider</option>
                      {providers.map((provider) => (
                        <option key={provider.instanceId} value={provider.instanceId}>
                          {provider.displayName ?? provider.driver} ({provider.instanceId})
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block space-y-1">
                    <span className="block text-xs font-medium text-muted-foreground">模型</span>
                    {selectedProvider && resolvedModels.models.length > 0 ? (
                      <select
                        className={SELECT_CLASS}
                        value={role.model ?? ""}
                        onChange={(event) => {
                          const slug = event.target.value;
                          patchBot(botId, (cur) => ({
                            ...cur,
                            ...(slug ? { model: slug } : { model: undefined }),
                          }));
                        }}
                      >
                        <option value="">默认模型</option>
                        <LunaNativeModelOptionList
                          groups={resolvedModels.groups}
                          hasSubProviders={resolvedModels.hasSubProviders}
                        />
                      </select>
                    ) : (
                      <input
                        type="text"
                        className={`${INPUT_CLASS} font-mono`}
                        placeholder="模型 slug（可选）"
                        value={role.model ?? ""}
                        onChange={(event) => {
                          const model = event.target.value.trim();
                          patchBot(botId, (cur) => ({
                            ...cur,
                            ...(model ? { model } : { model: undefined }),
                          }));
                        }}
                      />
                    )}
                  </label>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)_minmax(0,0.9fr)]">
                  <label className="block space-y-1">
                    <span className="block text-xs font-medium text-muted-foreground">
                      权限模式
                    </span>
                    <select
                      className={SELECT_CLASS}
                      value={role.runtimeMode}
                      onChange={(event) =>
                        patchBot(botId, (cur) => ({
                          ...cur,
                          runtimeMode: event.target.value as RuntimeMode,
                        }))
                      }
                    >
                      <option value="approval-required">approval-required</option>
                      <option value="auto-accept-edits">auto-accept-edits</option>
                      <option value="auto">auto</option>
                      <option value="full-access">full-access</option>
                    </select>
                  </label>

                  <label className="block space-y-1">
                    <span className="block text-xs font-medium text-muted-foreground">
                      交互模式
                    </span>
                    <select
                      className={SELECT_CLASS}
                      value={role.interactionMode ?? "default"}
                      onChange={(event) =>
                        patchBot(botId, (cur) => ({
                          ...cur,
                          interactionMode: event.target.value as ProviderInteractionMode,
                        }))
                      }
                    >
                      <option value="default">default</option>
                      <option value="plan">plan</option>
                    </select>
                  </label>

                  <label className="block space-y-1">
                    <span className="block text-xs font-medium text-muted-foreground">工作区</span>
                    <select
                      className={SELECT_CLASS}
                      value={role.workspace ?? "root"}
                      onChange={(event) =>
                        patchBot(botId, (cur) => ({
                          ...cur,
                          workspace: event.target.value as "root" | "worktree",
                        }))
                      }
                    >
                      <option value="worktree">worktree</option>
                      <option value="root">root</option>
                    </select>
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="block text-xs font-medium text-muted-foreground">
                    角色系统职责 Prompt
                  </span>
                  <textarea
                    rows={3}
                    className={TEXTAREA_CLASS}
                    placeholder="描述该 Bot 专长的检查清单、纪律和产出规范..."
                    value={role.rolePrompt ?? ""}
                    onChange={(event) => {
                      const val = event.target.value;
                      patchBot(botId, (cur) => ({
                        ...cur,
                        ...(val ? { rolePrompt: val } : { rolePrompt: undefined }),
                      }));
                    }}
                  />
                </label>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
