import type { LunaAgentPresetUpsertInput } from "@t3tools/contracts/lunaAgents";
import { LUNA_AGENT_TEMPLATES } from "@t3tools/shared/lunaAgentTemplates";
import { BotIcon, FilePlus2Icon, LockIcon, WrenchIcon } from "lucide-react";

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

const EMPTY_AGENT_TEMPLATE: LunaAgentPresetUpsertInput = {
  id: "",
  name: "",
  description: "",
  accessMode: "read-only",
  delegationRole: "research",
  isolation: "shared",
  tags: [],
  prompt: "",
};

export function LunaAgentTemplateModal({
  open,
  onOpenChange,
  onPickTemplate,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPickTemplate: (template: LunaAgentPresetUpsertInput) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-2xl" data-luna-agent-template-modal="true">
        <DialogHeader>
          <DialogTitle>从模板新建智能体</DialogTitle>
          <DialogDescription>
            挑选一个预设角色模板快速起步，或从空白配置新建静态智能体档案（保存为
            `.md`，不后台常驻进程）。
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-3">
            <button
              type="button"
              data-luna-agent-template="blank"
              onClick={() => {
                onPickTemplate(EMPTY_AGENT_TEMPLATE);
                onOpenChange(false);
              }}
              className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-dashed border-border bg-card/50 px-4 py-3 text-left transition-colors hover:border-primary/50 hover:bg-card"
            >
              <div className="flex items-center gap-3">
                <FilePlus2Icon className="size-4 shrink-0 text-muted-foreground" />
                <div>
                  <p className="text-sm font-medium text-foreground">从空白开始</p>
                  <p className="text-2xs text-muted-foreground">
                    自定义名称、权限边界（只读/开发）、默认模型与 Markdown 职责指令
                  </p>
                </div>
              </div>
              <Badge size="sm" variant="outline">
                空白
              </Badge>
            </button>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {LUNA_AGENT_TEMPLATES.map((template) => {
                const isReadOnly = template.accessMode === "read-only";
                return (
                  <button
                    key={template.id}
                    type="button"
                    data-luna-agent-template={template.id}
                    onClick={() => {
                      const { badge: _badge, ...preset } = template;
                      onPickTemplate(preset);
                      onOpenChange(false);
                    }}
                    className="flex cursor-pointer flex-col justify-between gap-2 rounded-xl border border-border/70 bg-card/60 p-3.5 text-left transition-colors hover:border-primary/50 hover:bg-card"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
                          <BotIcon className="size-3.5 text-primary" />
                          <span>{template.name}</span>
                        </span>
                        <Badge size="sm" variant={isReadOnly ? "info" : "warning"}>
                          {isReadOnly ? (
                            <LockIcon className="size-2.5" />
                          ) : (
                            <WrenchIcon className="size-2.5" />
                          )}
                          <span>{template.badge}</span>
                        </Badge>
                      </div>
                      <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                        {template.description}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {(template.tags ?? []).map((tag) => (
                        <Badge key={tag} size="sm" variant="outline">
                          {tag}
                        </Badge>
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
