import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  LunaAgentAccessMode,
  LunaAgentPreset,
  LunaAgentPresetUpsertInput,
} from "@t3tools/contracts/lunaAgents";
import {
  parseLunaAgentMarkdown,
  serializeLunaAgentMarkdown,
} from "@t3tools/shared/lunaAgentMarkdown";
import {
  BotIcon,
  DownloadIcon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  UploadIcon,
  WrenchIcon,
} from "lucide-react";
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
import { requestConfirmDialog } from "../../confirmDialog";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { cn } from "~/lib/utils";
import { LunaAgentEditorDialog } from "./LunaAgentEditorDialog";
import { LunaAgentTemplateModal } from "./LunaAgentTemplateModal";

function downloadAgentMarkdown(agent: LunaAgentPreset) {
  const markdown = serializeLunaAgentMarkdown(agent);
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${agent.id}.md`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function LunaAgentsListView({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const query = useEnvironmentQuery(serverEnvironment.lunaAgents({ environmentId, input: {} }));
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const providerNames = new Map<string, string>(
    providers.map((p) => [p.instanceId, p.displayName ?? p.instanceId]),
  );

  const canSave = useAtomValue(serverEnvironment.saveLunaAgent.permissionAtom(environmentId));
  const canDelete = useAtomValue(serverEnvironment.deleteLunaAgent.permissionAtom(environmentId));
  const deleteAgent = useAtomCommand(serverEnvironment.deleteLunaAgent, {
    label: "delete luna agent",
    reportFailure: false,
  });

  const [searchQuery, setSearchQuery] = useState("");
  const [accessFilter, setAccessFilter] = useState<"all" | LunaAgentAccessMode>("all");
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [editorState, setEditorState] = useState<{
    readonly open: boolean;
    readonly value: LunaAgentPresetUpsertInput;
    readonly isEditing: boolean;
  } | null>(null);
  const [pasteImportOpen, setPasteImportOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");

  const agents = query.data?.agents ?? [];
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredAgents = agents.filter((agent) => {
    if (accessFilter !== "all" && agent.accessMode !== accessFilter) return false;
    if (!normalizedQuery) return true;
    return (
      agent.name.toLowerCase().includes(normalizedQuery) ||
      agent.id.toLowerCase().includes(normalizedQuery) ||
      agent.description.toLowerCase().includes(normalizedQuery) ||
      (agent.tags ?? []).some((tag) => tag.toLowerCase().includes(normalizedQuery))
    );
  });

  const handleDelete = async (agent: LunaAgentPreset) => {
    const confirmed = await (requestConfirmDialog(
      `确定删除智能体「${agent.name}」（${agent.id}.md）？此操作会移除本地预设文件，不影响已有历史会话。`,
      { variant: "destructive" },
    ) ?? Promise.resolve(true));
    if (!confirmed) return;

    const result = await deleteAgent({ environmentId, input: { id: agent.id } });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: "删除智能体失败",
        description: failure instanceof Error ? failure.message : String(failure),
      });
    } else if (result._tag === "Success") {
      toastManager.add({ type: "success", title: `已删除智能体「${agent.name}」` });
    }
  };

  const openEditorFromMarkdown = (raw: string, fallbackName?: string) => {
    const parsed = parseLunaAgentMarkdown(raw, {
      fallbackId: fallbackName?.replace(/\.md$/i, ""),
      fallbackName: fallbackName?.replace(/\.md$/i, ""),
    });
    setEditorState({ open: true, value: parsed, isEditing: false });
  };

  const isLoading = query.isPending && !query.data;
  const resultState = query.error ? String(query.error) : null;

  return (
    <div className="space-y-4" data-luna-agents-list-view="true">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <div className="relative min-w-52 flex-1 sm:max-w-xs">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="按名称或描述搜索"
              aria-label="按名称或描述搜索"
              className="h-8 w-full rounded-md border border-input bg-background pr-2.5 pl-8 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring"
            />
          </div>

          <div className="flex items-center gap-1 rounded-lg border border-border/70 bg-muted/35 p-0.5">
            {(
              [
                { value: "all", label: `全部 (${agents.length})` },
                {
                  value: "read-only",
                  label: `只读 (${agents.filter((a) => a.accessMode === "read-only").length})`,
                },
                {
                  value: "develop",
                  label: `开发 (${agents.filter((a) => a.accessMode === "develop").length})`,
                },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setAccessFilter(opt.value)}
                className={cn(
                  "cursor-pointer rounded-md px-2.5 py-1 text-xs transition-colors",
                  accessFilter === opt.value
                    ? "bg-background font-medium text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".md,text/markdown,text/plain"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0] ?? null;
              if (file) {
                const raw = await file.text();
                openEditorFromMarkdown(raw, file.name);
              }
              e.target.value = "";
            }}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={!canSave}
            onClick={() => setPasteImportOpen(true)}
            data-luna-import-markdown-btn="true"
          >
            <UploadIcon className="size-3.5" />
            <span>导入 Markdown</span>
          </Button>
          <Button
            size="sm"
            disabled={!canSave}
            onClick={() => setTemplateModalOpen(true)}
            data-luna-new-agent-btn="true"
          >
            <PlusIcon className="size-3.5" />
            <span>新建智能体</span>
          </Button>
        </div>
      </div>

      {resultState ? (
        <div className="rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-xs text-destructive">
          读取智能体目录失败：{resultState}
        </div>
      ) : null}

      {isLoading ? (
        <div className="rounded-xl border border-border/60 bg-card/40 px-4 py-10 text-center text-xs text-muted-foreground">
          正在加载本地智能体档案...
        </div>
      ) : filteredAgents.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border/70 bg-card/40 px-6 py-12 text-center">
          <BotIcon className="size-6 text-muted-foreground" />
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">
              {agents.length === 0 ? "还没有保存的智能体角色" : "没有符合筛选条件的智能体"}
            </p>
            <p className="text-xs text-muted-foreground">
              支持从内置模板快速创建、编写 `.md` 档案，或直接导入 `.claude/agents/*.md`。
            </p>
          </div>
          {agents.length === 0 ? (
            <Button size="sm" disabled={!canSave} onClick={() => setTemplateModalOpen(true)}>
              <PlusIcon className="size-3.5" />
              <span>从模板创建第一个智能体</span>
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {filteredAgents.map((agent) => {
            const isReadOnly = agent.accessMode === "read-only";
            const providerDisplay = agent.providerInstanceId
              ? (providerNames.get(agent.providerInstanceId) ?? agent.providerInstanceId)
              : null;
            return (
              <article
                key={agent.id}
                data-luna-agent-card={agent.id}
                className="flex flex-col justify-between gap-3 rounded-xl border border-border/70 bg-card/65 p-4"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <h3 className="truncate text-sm font-semibold text-foreground">
                        {agent.name}
                      </h3>
                      <p className="truncate font-mono text-3xs text-muted-foreground">
                        {agent.id}.md
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Badge size="sm" variant={isReadOnly ? "info" : "warning"}>
                        {isReadOnly ? (
                          <LockIcon className="size-2.5" />
                        ) : (
                          <WrenchIcon className="size-2.5" />
                        )}
                        <span>{isReadOnly ? "只读" : "开发"}</span>
                      </Badge>
                      <Badge size="sm" variant="outline">
                        {agent.delegationRole}
                      </Badge>
                    </div>
                  </div>

                  {agent.description ? (
                    <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                      {agent.description}
                    </p>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-1.5">
                    {providerDisplay || agent.model ? (
                      <Badge size="sm" variant="secondary">
                        <span className="max-w-52 truncate font-mono">
                          {[providerDisplay, agent.model].filter(Boolean).join(" · ")}
                        </span>
                      </Badge>
                    ) : null}
                    {(agent.tags ?? []).map((tag) => (
                      <Badge key={tag} size="sm" variant="outline">
                        {tag}
                      </Badge>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-border/50 pt-2.5">
                  <Button size="xs" variant="outline" onClick={() => downloadAgentMarkdown(agent)}>
                    <DownloadIcon className="size-3" />
                    <span>导出 .md</span>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!canSave}
                    onClick={() => setEditorState({ open: true, value: agent, isEditing: true })}
                  >
                    <PencilIcon className="size-3" />
                    <span>编辑</span>
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost-destructive"
                    disabled={!canDelete}
                    onClick={() => void handleDelete(agent)}
                  >
                    <Trash2Icon className="size-3" />
                    <span>删除</span>
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {query.data?.directory ? (
        <p className="truncate font-mono text-3xs text-muted-foreground">
          存储目录：{query.data.directory}
        </p>
      ) : null}

      <LunaAgentTemplateModal
        open={templateModalOpen}
        onOpenChange={setTemplateModalOpen}
        onPickTemplate={(template) =>
          setEditorState({ open: true, value: template, isEditing: false })
        }
      />

      {editorState?.open ? (
        <LunaAgentEditorDialog
          key={`${editorState.isEditing ? "edit" : "new"}:${editorState.value.id}`}
          open={editorState.open}
          onOpenChange={(next) => {
            if (!next) setEditorState(null);
          }}
          environmentId={environmentId}
          initialValue={editorState.value}
          isEditing={editorState.isEditing}
        />
      ) : null}

      <Dialog open={pasteImportOpen} onOpenChange={setPasteImportOpen}>
        <DialogPopup className="max-w-xl" data-luna-agent-import-dialog="true">
          <DialogHeader>
            <DialogTitle>导入智能体 Markdown</DialogTitle>
            <DialogDescription>
              支持粘贴 LunaCode 或 Claude Code（`.claude/agents/*.md`）Markdown
              内容，也可直接选择本地 `.md` 文件。
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-3">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setPasteImportOpen(false);
                  fileInputRef.current?.click();
                }}
              >
                <UploadIcon className="size-3.5" />
                <span>选择本地 `.md` 文件</span>
              </Button>
              <textarea
                rows={8}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder={`---\nname: Security Reviewer\ndescription: Audits auth checks\npermissionMode: plan\n---\n\nInspect handlers strictly read-only.`}
                className="w-full rounded-md border border-input bg-background p-2.5 font-mono text-xs text-foreground outline-none focus-visible:border-ring"
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPasteImportOpen(false)}>
              取消
            </Button>
            <Button
              disabled={!pasteText.trim()}
              data-luna-confirm-import-md="true"
              onClick={() => {
                openEditorFromMarkdown(pasteText);
                setPasteText("");
                setPasteImportOpen(false);
              }}
            >
              解析并继续编辑
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
