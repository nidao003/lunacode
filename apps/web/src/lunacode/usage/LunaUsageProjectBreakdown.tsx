import type { UsageProjectOption } from "@t3tools/client-runtime/lunacode/usage-filters";
import { formatCount, formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { FolderGit2Icon, FolderIcon } from "lucide-react";

import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { Badge } from "../../components/ui/badge";
import { PROVIDER_PRESENTATION } from "../../components/usage/usageProviders";
import { cn } from "~/lib/utils";

export function LunaUsageProjectBreakdown({
  projects,
  selectedProjectKeys,
  metric = "tokens",
  onToggleProject,
}: {
  readonly projects: readonly UsageProjectOption[];
  readonly selectedProjectKeys: ReadonlySet<string> | null;
  readonly metric?: "tokens" | "cost" | undefined;
  readonly onToggleProject: (option: UsageProjectOption) => void;
}) {
  if (projects.length === 0) return null;

  const peak = projects.reduce(
    (max, item) => Math.max(max, metric === "cost" ? item.costUsd : item.totalTokens),
    0,
  );

  return (
    <section
      className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card/50 p-4"
      data-luna-usage-projects="true"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-medium text-foreground">按项目消耗分布</h2>
          <p className="text-2xs text-muted-foreground">
            点击项目可切换过滤全部指标、热力图与模型排行（外部终端同目录调用一并计入）
          </p>
        </div>
        <span className="text-2xs text-muted-foreground tabular-nums">
          共 {projects.length} 个项目归类
        </span>
      </div>

      <div className="space-y-1.5">
        {projects.map((project) => {
          const selected = selectedProjectKeys?.has(project.key) === true;
          const value = metric === "cost" ? project.costUsd : project.totalTokens;
          const widthPercent = peak > 0 ? Math.max(2, Math.round((value / peak) * 100)) : 0;
          const share = metric === "cost" ? project.costShare : project.tokenShare;

          return (
            <button
              key={project.key}
              type="button"
              onClick={() => onToggleProject(project)}
              data-luna-usage-project-row={project.key}
              aria-pressed={selected}
              className={cn(
                "group relative flex w-full cursor-pointer items-center justify-between gap-3 overflow-hidden rounded-lg border px-3 py-2 text-left text-xs transition-colors",
                selected
                  ? "border-foreground/40 bg-accent/70 text-foreground"
                  : "border-border/60 bg-background/60 hover:bg-muted/50",
              )}
            >
              <div
                aria-hidden
                className="pointer-events-none absolute inset-y-0 left-0 bg-foreground/[0.04] transition-[width]"
                style={{ width: `${widthPercent}%` }}
              />
              <div className="relative flex min-w-0 flex-1 items-center gap-2.5">
                {project.isRegistered ? (
                  <FolderGit2Icon className="size-4 shrink-0 text-foreground/80" aria-hidden />
                ) : (
                  <FolderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate font-medium text-foreground">{project.label}</span>
                    {project.isRegistered ? (
                      <Badge size="sm" variant="outline">
                        工作区项目
                      </Badge>
                    ) : null}
                    {project.providers.map((provider) => {
                      const presentation = PROVIDER_PRESENTATION[provider];
                      return (
                        <ProviderInstanceIcon
                          key={provider}
                          driverKind={presentation.driverKind}
                          displayName={presentation.label}
                          className="size-3.5 shrink-0"
                          iconClassName="size-3"
                        />
                      );
                    })}
                  </div>
                  {project.subtitle ? (
                    <p className="truncate text-3xs text-muted-foreground">{project.subtitle}</p>
                  ) : null}
                </div>
              </div>

              <div className="relative flex shrink-0 items-baseline gap-4 tabular-nums">
                <span className="hidden text-2xs text-muted-foreground sm:inline">
                  {formatCount(project.sessions)} 会话
                </span>
                <span className="hidden text-2xs text-muted-foreground sm:inline">
                  {formatPercent(share)}
                </span>
                <span className="font-medium text-foreground">
                  {metric === "cost"
                    ? formatUsd(project.costUsd)
                    : formatTokens(project.totalTokens)}
                </span>
                <span className="hidden text-2xs text-muted-foreground md:inline">
                  {metric === "cost"
                    ? formatTokens(project.totalTokens)
                    : formatUsd(project.costUsd)}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
