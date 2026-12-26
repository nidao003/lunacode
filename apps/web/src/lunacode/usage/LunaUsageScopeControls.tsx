import { useAtomValue } from "@effect/atom-react";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import {
  buildUsageAccountOptions,
  buildUsageProjectOptions,
  type UsageAccountOption,
  type UsageProjectOption,
} from "@t3tools/client-runtime/lunacode/usage-filters";
import { summarizeAccountInstances } from "@t3tools/client-runtime/lunacode/multi-account";
import { formatCount, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import type { MergedUsage } from "@t3tools/shared/usageMerge";
import {
  ChevronDownIcon,
  FolderGit2Icon,
  FolderIcon,
  RotateCcwIcon,
  UsersIcon,
} from "lucide-react";
import { useState } from "react";

import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../../components/ui/menu";
import { PROVIDER_PRESENTATION } from "../../components/usage/usageProviders";
import { usePrimarySettings } from "../../hooks/useSettings";
import { useProjects } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import type { EnvironmentUsageStatus } from "@t3tools/client-runtime/state/usage-selection";
import type { UsageScopeFilter } from "../../state/usage";
import { cn } from "~/lib/utils";

export interface LunaUsageScopeState {
  readonly scopeFilter: UsageScopeFilter | undefined;
  readonly selectedAccountKeys: ReadonlySet<string> | null;
  readonly selectedProjectKeys: ReadonlySet<string> | null;
  readonly hasActiveFilter: boolean;
  readonly setSelectedAccountKeys: (next: ReadonlySet<string> | null) => void;
  readonly toggleProjectSelection: (option: UsageProjectOption) => void;
  readonly setSelectedProjects: (next: ReadonlyMap<string, readonly string[]> | null) => void;
  readonly resetScopeFilters: () => void;
}

export function useLunaUsageScopeState(): LunaUsageScopeState {
  const [selectedAccountMap, setSelectedAccountMap] = useState<ReadonlyMap<string, string> | null>(
    null,
  );
  const [selectedProjectMap, setSelectedProjectMap] = useState<ReadonlyMap<
    string,
    readonly string[]
  > | null>(null);

  const selectedAccountKeys =
    selectedAccountMap === null ? null : new Set(selectedAccountMap.keys());
  const selectedProjectKeys =
    selectedProjectMap === null ? null : new Set(selectedProjectMap.keys());

  const sourcePaths =
    selectedAccountMap === null ? undefined : [...new Set(selectedAccountMap.values())].sort();
  const projectFilter =
    selectedProjectMap === null
      ? undefined
      : [...new Set([...selectedProjectMap.values()].flat())].sort();

  const scopeFilter: UsageScopeFilter | undefined =
    sourcePaths === undefined && projectFilter === undefined
      ? undefined
      : {
          ...(sourcePaths === undefined ? {} : { sourcePaths }),
          ...(projectFilter === undefined ? {} : { projectFilter }),
        };

  const setSelectedAccountKeys = (
    nextKeys: ReadonlySet<string> | null,
    options?: readonly UsageAccountOption[],
  ) => {
    if (nextKeys === null) {
      setSelectedAccountMap(null);
      return;
    }
    const nextMap = new Map<string, string>();
    for (const key of nextKeys) {
      const fromOption = options?.find((item) => item.key === key)?.sourcePath;
      const fallback = selectedAccountMap?.get(key) ?? key.slice(key.indexOf("\u0000") + 1);
      if (fromOption ?? fallback) nextMap.set(key, fromOption ?? fallback);
    }
    setSelectedAccountMap(nextMap);
  };

  const toggleProjectSelection = (option: UsageProjectOption) => {
    setSelectedProjectMap((prev) => {
      if (prev === null) {
        return new Map([[option.key, option.rawCwds]]);
      }
      const next = new Map(prev);
      if (next.has(option.key)) {
        next.delete(option.key);
        return next.size === 0 ? null : next;
      }
      next.set(option.key, option.rawCwds);
      return next;
    });
  };

  const resetScopeFilters = () => {
    setSelectedAccountMap(null);
    setSelectedProjectMap(null);
  };

  return {
    scopeFilter,
    selectedAccountKeys,
    selectedProjectKeys,
    hasActiveFilter: selectedAccountMap !== null || selectedProjectMap !== null,
    setSelectedAccountKeys,
    toggleProjectSelection,
    setSelectedProjects: setSelectedProjectMap,
    resetScopeFilters,
  };
}

export function useLunaUsageScopeOptions({
  environments,
  merged,
  hiddenProviders,
  maskEmails = false,
}: {
  readonly environments: readonly EnvironmentUsageStatus[];
  readonly merged: MergedUsage;
  readonly hiddenProviders?: ReadonlySet<UsageProviderKind> | undefined;
  readonly maskEmails?: boolean | undefined;
}): {
  readonly accountOptions: readonly UsageAccountOption[];
  readonly projectOptions: readonly UsageProjectOption[];
} {
  const registeredProjects = useProjects();
  const providerInstances = usePrimarySettings((settings) => settings.providerInstances);
  const presentationsWithProviders = useAtomValue(
    environmentPresentations.presentationsWithProvidersAtom,
  );
  const serverProviders = [...presentationsWithProviders.values()].flatMap(
    (entry) => entry.serverConfig?.providers ?? [],
  );
  const accountSummaries = summarizeAccountInstances({
    providerInstances,
    serverProviders,
  }).filter((item) => item.enabled);

  const accountOptions = buildUsageAccountOptions({
    environments: environments ?? [],
    accountSummaries,
    hiddenProviders,
    maskEmails,
  });
  const projectOptions = buildUsageProjectOptions({
    mergedProjects: merged.projects ?? [],
    registeredProjects: registeredProjects.map((project) => ({
      workspaceRoot: project.workspaceRoot,
      title: project.title,
    })),
  });

  return { accountOptions, projectOptions };
}

export function LunaUsageScopeControls({
  accountOptions,
  projectOptions,
  selectedAccountKeys,
  selectedProjectKeys,
  metric = "tokens",
  onChangeAccounts,
  onChangeProjects,
  onReset,
  className,
}: {
  readonly accountOptions: readonly UsageAccountOption[];
  readonly projectOptions: readonly UsageProjectOption[];
  readonly selectedAccountKeys: ReadonlySet<string> | null;
  readonly selectedProjectKeys: ReadonlySet<string> | null;
  readonly metric?: "tokens" | "cost" | undefined;
  readonly onChangeAccounts: (next: ReadonlySet<string> | null) => void;
  readonly onChangeProjects: (next: ReadonlyMap<string, readonly string[]> | null) => void;
  readonly onReset: () => void;
  readonly className?: string | undefined;
}) {
  const allAccountsSelected = selectedAccountKeys === null;
  const selectedAccounts = allAccountsSelected
    ? accountOptions
    : accountOptions.filter((option) => selectedAccountKeys.has(option.key));
  const accountLabel =
    accountOptions.length === 0
      ? "全部账号"
      : allAccountsSelected || selectedAccounts.length === accountOptions.length
        ? "全部账号"
        : selectedAccounts.length === 0
          ? "未选账号"
          : selectedAccounts.length === 1
            ? selectedAccounts[0]!.label
            : `已选 ${selectedAccounts.length} 个账号`;

  const allProjectsSelected = selectedProjectKeys === null;
  const selectedProjects = allProjectsSelected
    ? projectOptions
    : projectOptions.filter((option) => selectedProjectKeys.has(option.key));
  const projectLabel =
    projectOptions.length === 0
      ? "全部项目"
      : allProjectsSelected || selectedProjects.length === projectOptions.length
        ? "全部项目"
        : selectedProjects.length === 0
          ? "未选项目"
          : selectedProjects.length === 1
            ? selectedProjects[0]!.label
            : `已选 ${selectedProjects.length} 个项目`;

  const hasFilter = selectedAccountKeys !== null || selectedProjectKeys !== null;

  return (
    <div
      className={cn("flex flex-wrap items-center gap-2 text-xs", className)}
      data-luna-usage-scope-controls="true"
    >
      <Menu>
        <MenuTrigger
          render={
            <Button size="xs" variant={selectedAccountKeys !== null ? "secondary" : "outline"} />
          }
          className="max-w-64"
          data-luna-usage-account-filter="true"
        >
          <UsersIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate">{accountLabel}</span>
          <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        </MenuTrigger>
        <MenuPopup align="start" className="min-w-64 max-w-88">
          <MenuCheckboxItem
            checked={allAccountsSelected}
            closeOnClick={false}
            onCheckedChange={(checked) => onChangeAccounts(checked ? null : new Set<string>())}
          >
            <span>全部账号</span>
          </MenuCheckboxItem>
          <MenuSeparator />
          {accountOptions.length === 0 ? (
            <p className="px-2 py-2 text-xs text-muted-foreground">
              暂无已授权读取的独立账号目录。
            </p>
          ) : (
            accountOptions.map((option) => {
              const checked = selectedAccountKeys === null || selectedAccountKeys.has(option.key);
              const presentation = PROVIDER_PRESENTATION[option.provider];
              return (
                <MenuCheckboxItem
                  key={option.key}
                  checked={checked}
                  closeOnClick={false}
                  onCheckedChange={(nextChecked) => {
                    const next = new Set(
                      selectedAccountKeys === null
                        ? accountOptions.map((item) => item.key)
                        : selectedAccountKeys,
                    );
                    if (nextChecked) next.add(option.key);
                    else next.delete(option.key);
                    onChangeAccounts(next.size === accountOptions.length ? null : next);
                  }}
                >
                  <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <ProviderInstanceIcon
                        driverKind={presentation.driverKind}
                        displayName={option.label}
                        className="size-3.5 shrink-0"
                        iconClassName="size-3"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate">{option.label}</span>
                          {option.isShared ? (
                            <Badge size="sm" variant="outline">
                              共享
                            </Badge>
                          ) : null}
                        </div>
                        {option.detail ? (
                          <p className="truncate text-3xs text-muted-foreground">{option.detail}</p>
                        ) : null}
                      </div>
                    </div>
                    <span className="shrink-0 text-3xs text-muted-foreground tabular-nums">
                      {formatCount(option.distinctSessions)} 会话
                    </span>
                  </div>
                </MenuCheckboxItem>
              );
            })
          )}
        </MenuPopup>
      </Menu>

      <Menu>
        <MenuTrigger
          render={
            <Button size="xs" variant={selectedProjectKeys !== null ? "secondary" : "outline"} />
          }
          className="max-w-64"
          data-luna-usage-project-filter="true"
        >
          <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate">{projectLabel}</span>
          <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        </MenuTrigger>
        <MenuPopup align="start" className="min-w-72 max-w-96 max-h-96 overflow-y-auto">
          <MenuCheckboxItem
            checked={allProjectsSelected}
            closeOnClick={false}
            onCheckedChange={(checked) =>
              onChangeProjects(checked ? null : new Map<string, readonly string[]>())
            }
          >
            <span>全部项目</span>
          </MenuCheckboxItem>
          <MenuSeparator />
          {projectOptions.length === 0 ? (
            <p className="px-2 py-2 text-xs text-muted-foreground">当前时间窗口暂无项目数据。</p>
          ) : (
            projectOptions.map((option) => {
              const checked = selectedProjectKeys === null || selectedProjectKeys.has(option.key);
              return (
                <MenuCheckboxItem
                  key={option.key}
                  checked={checked}
                  closeOnClick={false}
                  onCheckedChange={(nextChecked) => {
                    const next = new Map<string, readonly string[]>();
                    const source =
                      selectedProjectKeys === null
                        ? projectOptions
                        : projectOptions.filter((item) => selectedProjectKeys.has(item.key));
                    for (const item of source) next.set(item.key, item.rawCwds);
                    if (nextChecked) next.set(option.key, option.rawCwds);
                    else next.delete(option.key);
                    onChangeProjects(next.size === projectOptions.length ? null : next);
                  }}
                >
                  <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                      {option.isRegistered ? (
                        <FolderGit2Icon
                          className="size-3.5 shrink-0 text-foreground/80"
                          aria-hidden
                        />
                      ) : (
                        <FolderIcon
                          className="size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                      )}
                      <div className="min-w-0">
                        <p className="truncate">{option.label}</p>
                        {option.subtitle ? (
                          <p className="truncate text-3xs text-muted-foreground">
                            {option.subtitle}
                          </p>
                        ) : null}
                      </div>
                    </div>
                    <span className="shrink-0 text-3xs text-muted-foreground tabular-nums">
                      {metric === "cost"
                        ? formatUsd(option.costUsd)
                        : formatTokens(option.totalTokens)}
                    </span>
                  </div>
                </MenuCheckboxItem>
              );
            })
          )}
        </MenuPopup>
      </Menu>

      {hasFilter ? (
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={onReset}
          data-luna-usage-scope-reset="true"
        >
          <RotateCcwIcon className="size-3" aria-hidden />
          <span>重置筛选</span>
        </Button>
      ) : null}
    </div>
  );
}
