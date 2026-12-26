import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  type LunaAgentAccessMode,
  type LunaAgentIsolation,
  type LunaAgentPresetUpsertInput,
  LunaAgentPresetId,
  type LunaDelegationRole,
} from "@t3tools/contracts/lunaAgents";
import {
  parseLunaAgentMarkdown,
  serializeLunaAgentMarkdown,
  slugifyAgentId,
} from "@t3tools/shared/lunaAgentMarkdown";
import { DownloadIcon, LockIcon, UploadIcon, WrenchIcon } from "lucide-react";
import { useRef, useState } from "react";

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
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  DELEGATION_ROLES,
  buildDelegationProviderCandidates,
  evaluateCachedProviderQuota,
} from "../lunaDelegationDialog.logic";
import {
  resolveLunaProviderModels,
  resolveLunaVisibleDefaultModelSlug,
  useLunaMergedSettings,
} from "../lunaModelOptions";
import { LunaNativeModelOptionList } from "../LunaModelSelectItems";
import { cn } from "~/lib/utils";

function triggerMarkdownDownload(fileName: string, content: string) {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function LunaAgentEditorDialog({
  open,
  onOpenChange,
  environmentId,
  initialValue,
  isEditing = false,
  onSaved,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly initialValue: LunaAgentPresetUpsertInput;
  readonly isEditing?: boolean | undefined;
  readonly onSaved?: (() => void) | undefined;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const [renderNowMs] = useState(() => Date.now());
  const candidates = buildDelegationProviderCandidates(providers, renderNowMs, null);

  const [id, setId] = useState(initialValue.id);
  const [idTouched, setIdTouched] = useState(isEditing || Boolean(initialValue.id));
  const [name, setName] = useState(initialValue.name);
  const [description, setDescription] = useState(initialValue.description);
  const [tagsText, setTagsText] = useState((initialValue.tags ?? []).join(", "));
  const [accessMode, setAccessMode] = useState<LunaAgentAccessMode>(initialValue.accessMode);
  const [delegationRole, setDelegationRole] = useState<LunaDelegationRole>(
    initialValue.delegationRole,
  );
  const [providerInstanceId, setProviderInstanceId] = useState(
    initialValue.providerInstanceId ?? "",
  );
  const [model, setModel] = useState(initialValue.model ?? "");
  const [isolation, setIsolation] = useState<LunaAgentIsolation>(
    initialValue.isolation ?? (initialValue.accessMode === "read-only" ? "shared" : "worktree"),
  );
  const [prompt, setPrompt] = useState(initialValue.prompt);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSave = useAtomValue(serverEnvironment.saveLunaAgent.permissionAtom(environmentId));
  const saveLunaAgent = useAtomCommand(serverEnvironment.saveLunaAgent, {
    label: "save luna agent",
    reportFailure: false,
  });

  const selectedCandidate =
    candidates.find((c) => c.provider.instanceId === providerInstanceId) ?? null;
  const settings = useLunaMergedSettings(environmentId);
  const resolvedModels = resolveLunaProviderModels({
    provider: selectedCandidate?.provider,
    settings,
    selectedModelSlug: model,
  });
  const availableModels = resolvedModels.models;
  const quotaStatus = selectedCandidate
    ? evaluateCachedProviderQuota(selectedCandidate.provider, renderNowMs, model || undefined)
    : null;

  const buildPayload = (): LunaAgentPresetUpsertInput | null => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("请填写智能体显示名称。");
      return null;
    }
    const resolvedId = id.trim() || slugifyAgentId(trimmedName, `agent-${Date.now()}`);
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(resolvedId)) {
      setError("标识 ID 须以英文/数字开头，仅支持字母、数字、点、下划线和连字符。");
      return null;
    }
    const tags = tagsText
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
      .map((item) => TrimmedNonEmptyString.make(item));

    return {
      id: LunaAgentPresetId.make(resolvedId),
      name: TrimmedNonEmptyString.make(trimmedName),
      description: description.trim(),
      accessMode,
      delegationRole,
      ...(providerInstanceId.trim()
        ? { providerInstanceId: TrimmedNonEmptyString.make(providerInstanceId.trim()) }
        : {}),
      ...(model.trim() ? { model: TrimmedNonEmptyString.make(model.trim()) } : {}),
      isolation: accessMode === "read-only" ? "shared" : isolation,
      ...(tags.length > 0 ? { tags } : {}),
      prompt: prompt.trim(),
    };
  };

  const handleSave = async () => {
    if (saving || !canSave) return;
    setError(null);
    const payload = buildPayload();
    if (!payload) return;

    setSaving(true);
    const result = await saveLunaAgent({ environmentId, input: payload });
    setSaving(false);
    if (result._tag === "Failure") {
      setError(isAtomCommandInterrupted(result) ? null : String(squashAtomCommandFailure(result)));
      return;
    }
    toastManager.add({
      type: "success",
      title: `已保存智能体「${payload.name}」`,
      description: `${payload.id}.md`,
    });
    onSaved?.();
    onOpenChange(false);
  };

  const handleExportMd = () => {
    const payload = buildPayload();
    if (!payload) return;
    triggerMarkdownDownload(`${payload.id}.md`, serializeLunaAgentMarkdown(payload));
  };

  const handleImportFile = async (file: File | null) => {
    if (!file) return;
    const raw = await file.text();
    const parsed = parseLunaAgentMarkdown(raw, {
      fallbackId: id.trim() || file.name.replace(/\.md$/i, ""),
      fallbackName: name.trim() || undefined,
    });
    if (!isEditing) {
      setId(parsed.id);
      setIdTouched(true);
    }
    setName(parsed.name);
    setDescription(parsed.description);
    setAccessMode(parsed.accessMode);
    setDelegationRole(parsed.delegationRole);
    setProviderInstanceId(parsed.providerInstanceId ?? "");
    setModel(parsed.model ?? "");
    setIsolation(parsed.isolation ?? (parsed.accessMode === "read-only" ? "shared" : "worktree"));
    setTagsText((parsed.tags ?? []).join(", "));
    setPrompt(parsed.prompt);
    toastManager.add({ type: "info", title: "已从 Markdown 填入字段" });
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogPopup className="max-w-2xl" data-luna-agent-editor-dialog="true">
        <DialogHeader>
          <DialogTitle>
            {isEditing ? `编辑智能体 · ${initialValue.name}` : "新建智能体"}
          </DialogTitle>
          <DialogDescription>
            配置独立角色档案（以 `.md` 文件落盘，不常驻后台进程），可在单次委派、`@`
            提及与工作流中复用。
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-5">
            <section className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                1. 基本信息
              </h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1">
                  <span className="block text-xs font-medium text-foreground">名称</span>
                  <input
                    type="text"
                    value={name}
                    data-luna-agent-field="name"
                    onChange={(e) => {
                      const nextName = e.target.value;
                      setName(nextName);
                      if (!idTouched && !isEditing) {
                        setId(slugifyAgentId(nextName, "custom-agent"));
                      }
                    }}
                    placeholder="例如：只读安全审查员"
                    className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="block text-xs font-medium text-foreground">
                    档案 ID（文件名 `.md`）
                  </span>
                  <input
                    type="text"
                    value={id}
                    disabled={isEditing}
                    data-luna-agent-field="id"
                    onChange={(e) => {
                      setIdTouched(true);
                      setId(e.target.value);
                    }}
                    placeholder="security-reviewer"
                    className="h-8 w-full rounded-md border border-input bg-background px-2.5 font-mono text-xs text-foreground outline-none disabled:opacity-60 focus-visible:border-ring"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
                <label className="block space-y-1">
                  <span className="block text-xs font-medium text-foreground">一句话职责描述</span>
                  <input
                    type="text"
                    value={description}
                    data-luna-agent-field="description"
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="说明适用场景与关键约束，便于检索和协作挑选"
                    className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="block text-xs font-medium text-foreground">
                    标签（英文逗号分隔）
                  </span>
                  <input
                    type="text"
                    value={tagsText}
                    onChange={(e) => setTagsText(e.target.value)}
                    placeholder="审查, 只读, 安全"
                    className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
                  />
                </label>
              </div>
            </section>

            <section className="space-y-3 border-t border-border/60 pt-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                2. 权限边界与默认配置
              </h3>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  data-luna-agent-access="read-only"
                  aria-pressed={accessMode === "read-only"}
                  onClick={() => {
                    setAccessMode("read-only");
                    setIsolation("shared");
                  }}
                  className={cn(
                    "flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-left transition-colors",
                    accessMode === "read-only"
                      ? "border-info bg-info/10"
                      : "border-border/70 bg-card/50 hover:bg-card",
                  )}
                >
                  <LockIcon className="mt-0.5 size-4 shrink-0 text-info-foreground" />
                  <div className="space-y-0.5">
                    <p className="text-xs font-semibold text-foreground">
                      只读分析（推荐安全边界）
                    </p>
                    <p className="text-2xs leading-relaxed text-muted-foreground">
                      运行时强约束为 `approval-required` + `plan`
                      模式并注入只读禁写提示，仅搜索与分析。
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  data-luna-agent-access="develop"
                  aria-pressed={accessMode === "develop"}
                  onClick={() => {
                    setAccessMode("develop");
                    setIsolation("worktree");
                  }}
                  className={cn(
                    "flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-left transition-colors",
                    accessMode === "develop"
                      ? "border-warning bg-warning-surface/45"
                      : "border-border/70 bg-card/50 hover:bg-card",
                  )}
                >
                  <WrenchIcon className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
                  <div className="space-y-0.5">
                    <p className="text-xs font-semibold text-foreground">
                      开发修改（可编辑 / 测试）
                    </p>
                    <p className="text-2xs leading-relaxed text-muted-foreground">
                      继承发起会话权限上限，默认在隔离 Worktree 中编写补丁与跑单测。
                    </p>
                  </div>
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <label className="block space-y-1">
                  <span className="block text-xs font-medium text-foreground">委派角色</span>
                  <select
                    value={delegationRole}
                    onChange={(e) => setDelegationRole(e.target.value as LunaDelegationRole)}
                    className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
                  >
                    {DELEGATION_ROLES.map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-medium text-foreground">默认 Provider</span>
                    {quotaStatus ? (
                      <Badge size="sm" variant={quotaStatus.badgeVariant}>
                        {quotaStatus.label}
                      </Badge>
                    ) : null}
                  </div>
                  <select
                    value={providerInstanceId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setProviderInstanceId(nextId);
                      const cand = candidates.find((c) => c.provider.instanceId === nextId);
                      setModel(
                        resolveLunaVisibleDefaultModelSlug(cand?.provider, settings) ??
                          cand?.defaultModelSlug ??
                          "",
                      );
                    }}
                    className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring"
                  >
                    <option value="">跟随会话默认</option>
                    {candidates.map((cand) => (
                      <option key={cand.provider.instanceId} value={cand.provider.instanceId}>
                        {cand.displayName} ({cand.quota.label})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="block text-xs font-medium text-foreground">默认模型</span>
                  {availableModels.length > 0 ? (
                    <select
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                      className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:border-ring"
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
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                      placeholder="可选模型 slug"
                      className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:border-ring"
                    />
                  )}
                </label>
              </div>

              {accessMode === "develop" ? (
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground/85">
                  <input
                    type="checkbox"
                    checked={isolation === "worktree"}
                    onChange={(e) => setIsolation(e.target.checked ? "worktree" : "shared")}
                    className="size-3.5 accent-primary"
                  />
                  <span>委派时默认启用隔离 Worktree</span>
                </label>
              ) : null}
            </section>

            <section className="space-y-2 border-t border-border/60 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  3. 角色指令 Markdown
                </h3>
                <div className="flex items-center gap-1.5">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".md,text/markdown,text/plain"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0] ?? null;
                      void handleImportFile(file);
                      e.target.value = "";
                    }}
                  />
                  <Button size="xs" variant="outline" onClick={() => fileInputRef.current?.click()}>
                    <UploadIcon className="size-3" />
                    <span>导入 `.md`</span>
                  </Button>
                  <Button size="xs" variant="outline" onClick={handleExportMd}>
                    <DownloadIcon className="size-3" />
                    <span>导出 `.md`</span>
                  </Button>
                </div>
              </div>
              <textarea
                rows={7}
                value={prompt}
                data-luna-agent-field="prompt"
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="用 Markdown 描述智能体的思维方式、检查清单与交付格式要求..."
                className="w-full rounded-md border border-input bg-background p-2.5 font-mono text-xs leading-relaxed text-foreground outline-none focus-visible:border-ring"
              />
            </section>

            {error ? (
              <p className="text-xs text-destructive-foreground" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            disabled={saving || !canSave}
            data-luna-agent-save="true"
            onClick={() => void handleSave()}
          >
            {saving ? "保存中..." : "保存智能体"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
