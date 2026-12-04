import { useNavigate, useSearch } from "@tanstack/react-router";
import { useLocale } from "gt-react";

import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { SidebarInset } from "../../components/ui/sidebar";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { isElectron } from "~/env";
import { LunaOverviewNowTab } from "./LunaOverviewNowTab";
import { LunaOverviewStatsTab } from "./LunaOverviewStatsTab";

export type OverviewTab = "now" | "stats";

function formatOverviewDateLabel(locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale === "en" ? "zh-CN" : locale, {
      month: "long",
      day: "numeric",
      weekday: "short",
    }).format(new Date());
  } catch {
    return "";
  }
}

export function LunaOverviewPage() {
  const search = useSearch({ from: "/_chat/overview" });
  const navigate = useNavigate();
  const locale = useLocale();
  const activeTab: OverviewTab = search.tab === "stats" ? "stats" : "now";
  const dateLabel = formatOverviewDateLabel(locale);

  const switchTab = (tab: OverviewTab) => {
    void navigate({
      to: "/overview",
      search: { tab },
      replace: true,
    });
  };

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="justify-between border-b">
          <div className="flex min-w-0 items-baseline gap-2.5">
            <h1 className="text-base font-semibold text-foreground">总览</h1>
            {dateLabel ? (
              <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                {dateLabel}
              </span>
            ) : null}
          </div>

          <ToggleGroup
            aria-label="总览视图切换"
            variant="segmented"
            value={[activeTab]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "now" || value === "stats") {
                switchTab(value);
              }
            }}
          >
            <Toggle value="now" data-luna-overview-tab="now">
              现在
            </Toggle>
            <Toggle value="stats" data-luna-overview-tab="stats">
              统计
            </Toggle>
          </ToggleGroup>
        </WorkspacePageHeader>

        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="expanded">
            {activeTab === "stats" ? <LunaOverviewStatsTab /> : <LunaOverviewNowTab />}
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}
