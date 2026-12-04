import { Link, useLocation } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronRightIcon, MessagesSquareIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { useSidebar } from "../../components/ui/sidebar";
import { cn } from "~/lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";

export function LunaSidebarDiscussionsSection() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const { isMobile, setOpenMobile } = useSidebar();
  const environmentId = usePrimaryEnvironmentId();
  const [collapsed, setCollapsed] = useState(false);

  const listQuery = useEnvironmentQuery(
    environmentId ? serverEnvironment.lunaDiscussionsLive({ environmentId, input: {} }) : null,
  );
  const discussions = listQuery.data?.discussions ?? [];

  if (!environmentId) {
    return null;
  }

  const closeMobileSidebar = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
  };

  return (
    <div
      data-luna-sidebar-discussions="true"
      className="mb-2 border-b border-sidebar-border/60 pb-2"
    >
      <div className="flex h-7 items-center justify-between gap-1 px-1.5">
        <button
          type="button"
          onClick={() => setCollapsed((prev) => !prev)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-2xs font-medium text-sidebar-muted-foreground hover:text-sidebar-foreground"
        >
          {collapsed ? (
            <ChevronRightIcon aria-hidden="true" className="size-3 shrink-0" />
          ) : (
            <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0" />
          )}
          <MessagesSquareIcon aria-hidden="true" className="size-3 shrink-0" />
          <span className="truncate">群聊讨论</span>
          <span className="tabular-nums text-3xs opacity-75">{discussions.length}</span>
        </button>

        <Link
          to="/discussions/new"
          aria-label="新建群聊讨论"
          title="新建群聊讨论"
          data-luna-sidebar-new-discussion="true"
          onClick={closeMobileSidebar}
          className="inline-flex size-5 shrink-0 items-center justify-center rounded text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
        >
          <PlusIcon aria-hidden="true" className="size-3" />
        </Link>
      </div>

      {!collapsed && discussions.length > 0 ? (
        <ul className="mt-1 space-y-0.5 px-1">
          {discussions.slice(0, 12).map((disc) => {
            const active = pathname === `/discussions/${disc.id}`;
            return (
              <li key={disc.id}>
                <Link
                  to="/discussions/$discussionId"
                  params={{ discussionId: disc.id }}
                  onClick={closeMobileSidebar}
                  data-luna-sidebar-discussion-item={disc.id}
                  className={cn(
                    "flex h-7 items-center gap-2 rounded-md px-2 text-xs transition-colors",
                    active
                      ? "bg-sidebar-row-hover font-medium text-sidebar-foreground"
                      : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                  )}
                >
                  <span
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      disc.status === "active" && "bg-info",
                      disc.status === "paused" && "bg-warning",
                      disc.status === "concluded" && "bg-success",
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate">{disc.title}</span>
                  <span className="shrink-0 text-3xs tabular-nums opacity-70">
                    {disc.members.length}人
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
