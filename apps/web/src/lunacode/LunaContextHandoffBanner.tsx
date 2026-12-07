import { MessageSquarePlusIcon, TriangleAlertIcon } from "lucide-react";

import type { ComposerBannerStackItem } from "~/components/chat/ComposerBannerStack";
import { Button } from "~/components/ui/button";
import type { LunaContextHealthAdvisory } from "./contextTelemetry";

export function buildLunaHandoffBannerItem(input: {
  readonly advisory: LunaContextHealthAdvisory | null;
  readonly fuseTripped: boolean;
  readonly onOneClickHandoff: () => void;
  readonly onResetFuse?: (() => void) | undefined;
  readonly onDismiss: () => void;
}): ComposerBannerStackItem | null {
  const { advisory } = input;
  if (!advisory || advisory.level === "none") {
    return null;
  }

  return {
    id: `luna-handoff-advisory:${advisory.reason ?? "suggest"}:${advisory.compactionCount}`,
    variant: advisory.level === "urgent" ? "warning" : "info",
    group: "attention",
    icon: advisory.level === "urgent" ? <TriangleAlertIcon /> : <MessageSquarePlusIcon />,
    title: advisory.title,
    description: advisory.description,
    dismissLabel: "暂不提醒",
    onDismiss: input.onDismiss,
    actions: (
      <>
        <Button size="xs" variant="default" onClick={input.onOneClickHandoff}>
          一键带摘要开新窗
        </Button>
        {input.fuseTripped && input.onResetFuse ? (
          <Button size="xs" variant="ghost" onClick={input.onResetFuse}>
            解除熔断
          </Button>
        ) : null}
      </>
    ),
  };
}
