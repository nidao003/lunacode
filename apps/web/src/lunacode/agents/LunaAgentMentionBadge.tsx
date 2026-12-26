import type { LunaAgentAccessMode } from "@t3tools/contracts/lunaAgents";
import { LockIcon, WrenchIcon } from "lucide-react";

import { Badge } from "../../components/ui/badge";

export function LunaAgentMentionBadge({
  accessMode,
}: {
  readonly accessMode: LunaAgentAccessMode;
}) {
  return (
    <Badge size="sm" variant={accessMode === "read-only" ? "info" : "warning"} className="shrink-0">
      {accessMode === "read-only" ? (
        <LockIcon className="size-2.5" />
      ) : (
        <WrenchIcon className="size-2.5" />
      )}
      <span>{accessMode === "read-only" ? "只读智能体" : "开发智能体"}</span>
    </Badge>
  );
}

export function formatLunaAgentDraftMention(agent: {
  readonly name: string;
  readonly prompt: string;
}): string {
  return `[角色：${agent.name}]\n${agent.prompt}\n`;
}
