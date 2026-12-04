import { createFileRoute } from "@tanstack/react-router";
import { LunaAgentsPage, type AgentsPageTab } from "../lunacode/agents/LunaAgentsPage";

export interface AgentsSearch {
  readonly tab?: AgentsPageTab;
  readonly env?: string;
}

export const Route = createFileRoute("/_chat/agents")({
  validateSearch: (raw: Record<string, unknown>): AgentsSearch => ({
    ...(raw.tab === "agents" || raw.tab === "squads" ? { tab: raw.tab } : {}),
    ...(typeof raw.env === "string" && raw.env ? { env: raw.env.slice(0, 200) } : {}),
  }),
  component: LunaAgentsPage,
});
