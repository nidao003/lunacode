import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PowerIcon, WorkflowIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { LunaSeedDefaultFlowsButton } from "./LunaNewFlowButton";

/** One-click enablement CTA shown on `/workflows` when the server has `workflowsEnabled` off. */
export function LunaEnableWorkflowsAction({
  environmentId,
}: {
  readonly environmentId: EnvironmentId | null;
}) {
  const [enabling, setEnabling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canUpdate = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "enable workflows from page",
    reportFailure: false,
  });

  if (environmentId === null) return null;

  const enable = async () => {
    if (enabling || !canUpdate) return;
    setEnabling(true);
    setError(null);
    const result = await updateSettings({
      environmentId,
      input: {
        patch: { workflowsEnabled: true },
      },
    });
    setEnabling(false);
    if (result._tag === "Failure") {
      setError(isAtomCommandInterrupted(result) ? null : String(squashAtomCommandFailure(result)));
    }
  };

  return (
    <div className="mt-2 flex flex-col items-center gap-2">
      <Button
        size="sm"
        disabled={enabling || !canUpdate}
        onClick={() => void enable()}
        data-luna-enable-workflows="true"
      >
        <PowerIcon aria-hidden="true" />
        <span>{enabling ? "正在开启..." : "立即开启多 Bot 工作流编排"}</span>
      </Button>
      {error ? <p className="text-xs text-destructive-foreground">{error}</p> : null}
    </div>
  );
}

/** Starter template seeding & visual designer shortcut for an empty `/workflows` view. */
export function LunaWorkflowsEmptyActions({
  environmentId,
  onOpenDefinitions,
  onSeeded,
}: {
  readonly environmentId: EnvironmentId;
  readonly onOpenDefinitions: () => void;
  readonly onSeeded?: (fileName: string) => void;
}) {
  return (
    <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
      <LunaSeedDefaultFlowsButton
        environmentId={environmentId}
        existingFileNames={[]}
        {...(onSeeded ? { onSeeded } : {})}
      />
      <Button size="sm" variant="default" onClick={onOpenDefinitions}>
        <WorkflowIcon aria-hidden="true" />
        <span>打开可视化编排</span>
      </Button>
    </div>
  );
}
