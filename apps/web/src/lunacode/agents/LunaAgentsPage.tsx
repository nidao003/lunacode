import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate, useSearch } from "@tanstack/react-router";

import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { SidebarInset } from "../../components/ui/sidebar";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { isElectron } from "~/env";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { LunaAgentsListView } from "./LunaAgentsListView";
import { LunaSquadsView } from "./LunaSquadsView";

export type AgentsPageTab = "agents" | "squads";

export function LunaAgentsPage() {
  const search = useSearch({ from: "/_chat/agents" });
  const navigate = useNavigate();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const { environments } = useEnvironments();

  const connectedEnvs = environments.filter((env) => connectedIds.includes(env.environmentId));
  const requestedEnvId = search.env ? EnvironmentId.make(search.env) : null;
  const environmentId =
    (requestedEnvId && connectedEnvs.some((env) => env.environmentId === requestedEnvId)
      ? requestedEnvId
      : connectedEnvs.find((env) => env.environmentId === primaryEnvironmentId)?.environmentId) ??
    connectedEnvs[0]?.environmentId ??
    primaryEnvironmentId ??
    null;

  const activeTab: AgentsPageTab = search.tab === "squads" ? "squads" : "agents";

  const updateSearch = (patch: { readonly tab?: AgentsPageTab; readonly env?: string }) => {
    void navigate({
      to: "/agents",
      search: {
        tab: patch.tab ?? activeTab,
        ...((patch.env ?? search.env) ? { env: patch.env ?? search.env } : {}),
      },
      replace: true,
    });
  };

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="justify-between border-b">
          <div className="flex min-w-0 items-center gap-3">
            <h1 className="text-base font-semibold text-foreground">智能体与团队</h1>
            {connectedEnvs.length > 1 && environmentId ? (
              <Select
                value={environmentId}
                onValueChange={(nextEnv) => {
                  if (nextEnv) updateSearch({ env: nextEnv });
                }}
              >
                <SelectTrigger size="sm" className="w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {connectedEnvs.map((env) => (
                    <SelectItem key={env.environmentId} value={env.environmentId}>
                      {env.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}
          </div>

          <ToggleGroup
            aria-label="智能体与团队视图切换"
            variant="segmented"
            value={[activeTab]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "agents" || value === "squads") {
                updateSearch({ tab: value });
              }
            }}
          >
            <Toggle value="agents" data-luna-agents-tab="agents">
              我的智能体
            </Toggle>
            <Toggle value="squads" data-luna-agents-tab="squads">
              团队
            </Toggle>
          </ToggleGroup>
        </WorkspacePageHeader>

        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="expanded">
            {environmentId === null ? (
              <div className="rounded-xl border border-dashed border-border px-6 py-12 text-center text-xs text-muted-foreground">
                暂无已连接的环境，请先启动或连接本地环境后再管理智能体预设。
              </div>
            ) : activeTab === "squads" ? (
              <LunaSquadsView environmentId={environmentId} />
            ) : (
              <LunaAgentsListView environmentId={environmentId} />
            )}
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}
