import { createFileRoute } from "@tanstack/react-router";
import { LunaOverviewPage, type OverviewTab } from "../lunacode/overview/LunaOverviewPage";

export interface OverviewSearch {
  readonly tab?: OverviewTab;
}

export const Route = createFileRoute("/_chat/overview")({
  validateSearch: (raw: Record<string, unknown>): OverviewSearch =>
    raw.tab === "stats" || raw.tab === "now" ? { tab: raw.tab } : {},
  component: LunaOverviewPage,
});
