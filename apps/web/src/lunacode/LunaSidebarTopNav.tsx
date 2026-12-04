import { Link, useLocation } from "@tanstack/react-router";
import {
  BotIcon,
  Clock3Icon,
  KanbanSquareIcon,
  LayoutGridIcon,
  PlusIcon,
  WorkflowIcon,
} from "lucide-react";

import { useSidebar } from "../components/ui/sidebar";
import { cn } from "~/lib/utils";
import { useProjects, useVisibleThreadShells } from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useUiStateStore } from "../uiStateStore";
import { classifyOverviewThreads } from "./overview/lunaOverview.logic";

export function LunaSidebarTopNav() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const { isMobile, setOpenMobile } = useSidebar();
  const threads = useVisibleThreadShells();
  const projects = useProjects();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const lunaTasksQuery = useEnvironmentQuery(
    primaryEnvironmentId
      ? serverEnvironment.lunaTasks({ environmentId: primaryEnvironmentId, input: {} })
      : null,
  );
  const activeTaskCount = (lunaTasksQuery.data?.tasks ?? []).filter(
    (task) => task.status === "running" || task.status === "review",
  ).length;
  const lastVisitedByThreadKey = useUiStateStore((state) => state.threadLastVisitedAtById);

  const overview = classifyOverviewThreads(threads, projects, lastVisitedByThreadKey);
  const closeMobileSidebar = () => {
    if (isMobile) {
      setOpenMobile(false);
    }
  };

  const navItems = [
    {
      key: "overview",
      label: "总览",
      to: "/overview" as const,
      active: pathname === "/overview",
      badge:
        overview.counts.waiting > 0
          ? { text: `等我 ${overview.counts.waiting}`, tone: "warning" as const }
          : overview.counts.running > 0
            ? { text: `${overview.counts.running}`, tone: "info" as const }
            : null,
      icon: LayoutGridIcon,
    },
    {
      key: "scheduled",
      label: "定时",
      to: "/settings/scheduled-tasks" as const,
      active: pathname === "/settings/scheduled-tasks",
      badge: null,
      icon: Clock3Icon,
    },
    {
      key: "agents",
      label: "智能体",
      to: "/agents" as const,
      active: pathname === "/agents",
      badge: null,
      icon: BotIcon,
    },
    {
      key: "tasks",
      label: "任务",
      to: "/tasks" as const,
      active: pathname === "/tasks",
      badge: activeTaskCount > 0 ? { text: `${activeTaskCount}`, tone: "info" as const } : null,
      icon: KanbanSquareIcon,
      quickCreateTo: "/tasks" as const,
    },
    {
      key: "workflows",
      label: "工作流",
      to: "/workflows" as const,
      active: pathname === "/workflows",
      badge: null,
      icon: WorkflowIcon,
    },
  ];

  return (
    <nav
      aria-label="主功能导航"
      data-luna-sidebar-top-nav="true"
      className="mb-1.5 flex flex-col gap-0.5 pb-1.5 border-b border-sidebar-border/60"
    >
      {navItems.map((item) => {
        const Icon = item.icon;
        if ("quickCreateTo" in item && item.quickCreateTo) {
          return (
            <div key={item.key} className="group/nav-row flex h-8 w-full items-center gap-0.5">
              <Link
                to={item.to}
                data-luna-nav-item={item.key}
                aria-current={item.active ? "page" : undefined}
                onClick={closeMobileSidebar}
                className={cn(
                  "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  item.active
                    ? "bg-sidebar-row-hover font-medium text-sidebar-foreground"
                    : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                )}
              >
                <Icon aria-hidden="true" className="size-4 shrink-0 text-(--sidebar-icon-color)" />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.badge ? (
                  <span className="shrink-0 rounded-full bg-info/15 px-1.5 py-0.5 text-3xs font-medium leading-none text-info-foreground tabular-nums">
                    {item.badge.text}
                  </span>
                ) : null}
              </Link>
              <Link
                to="/tasks"
                search={{ new: "1" }}
                aria-label="新建任务"
                title="新建任务"
                data-luna-nav-task-new="true"
                onClick={closeMobileSidebar}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
              >
                <PlusIcon aria-hidden="true" className="size-3.5" />
              </Link>
            </div>
          );
        }
        return (
          <Link
            key={item.key}
            to={item.to}
            data-luna-nav-item={item.key}
            aria-current={item.active ? "page" : undefined}
            onClick={closeMobileSidebar}
            className={cn(
              "flex h-8 w-full items-center gap-2 rounded-md px-2 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              item.active
                ? "bg-sidebar-row-hover font-medium text-sidebar-foreground"
                : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
            )}
          >
            <Icon aria-hidden="true" className="size-4 shrink-0 text-(--sidebar-icon-color)" />
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.badge ? (
              <span
                className={cn(
                  "shrink-0 rounded-full px-1.5 py-0.5 text-3xs font-medium leading-none tabular-nums",
                  item.badge.tone === "warning"
                    ? "bg-warning-surface text-warning-foreground"
                    : "bg-info/15 text-info-foreground",
                )}
              >
                {item.badge.text}
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
