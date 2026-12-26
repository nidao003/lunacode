import { useAtomValue } from "@effect/atom-react";
import { summarizeAccountInstances } from "@t3tools/client-runtime/lunacode/multi-account";
import {
  buildUsageAccountOptions,
  buildUsageProjectOptions,
  type UsageAccountOption,
  type UsageProjectOption,
} from "@t3tools/client-runtime/lunacode/usage-filters";
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { formatCount, formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import type { MergedUsage } from "@t3tools/shared/usageMerge";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { useProjects } from "../state/entities";
import { environmentPresentations } from "../state/presentation";
import type { EnvironmentUsageStatus, UsageScopeFilter } from "../state/usage";
import type { UsageChartMetric } from "../features/usage/usageChartData";

export function useLunaMobileUsageScope(input: {
  readonly selectedEnvironments: readonly EnvironmentUsageStatus[];
  readonly merged: MergedUsage;
}) {
  const [selectedAccountMap, setSelectedAccountMap] = useState<ReadonlyMap<string, string> | null>(
    null,
  );
  const [selectedProjectMap, setSelectedProjectMap] = useState<ReadonlyMap<
    string,
    readonly string[]
  > | null>(null);

  const registeredProjects = useProjects();
  const presentationsWithProviders = useAtomValue(
    environmentPresentations.presentationsWithProvidersAtom,
  );
  const serverProviders: ServerProvider[] = [];
  const mergedInstances: Record<string, ProviderInstanceConfig> = {};
  for (const entry of presentationsWithProviders.values()) {
    for (const provider of entry.serverConfig?.providers ?? []) {
      serverProviders.push(provider);
    }
    const instances = entry.serverConfig?.settings.providerInstances;
    if (instances) {
      for (const [id, cfg] of Object.entries(instances)) {
        if (!(id in mergedInstances)) mergedInstances[id] = cfg;
      }
    }
  }
  const accountSummaries = summarizeAccountInstances({
    providerInstances: mergedInstances,
    serverProviders,
  }).filter((item) => item.enabled);

  const accountOptions = buildUsageAccountOptions({
    environments: input.selectedEnvironments,
    accountSummaries,
  });
  const projectOptions = buildUsageProjectOptions({
    mergedProjects: input.merged.projects ?? [],
    registeredProjects: registeredProjects.map((project) => ({
      workspaceRoot: project.workspaceRoot,
      title: project.title,
    })),
  });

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

  const toggleAccount = (option: UsageAccountOption | null) => {
    if (option === null) {
      setSelectedAccountMap(null);
      return;
    }
    setSelectedAccountMap((prev) => {
      if (prev !== null && prev.size === 1 && prev.has(option.key)) {
        return null;
      }
      return new Map([[option.key, option.sourcePath]]);
    });
  };

  const toggleProject = (option: UsageProjectOption | null) => {
    if (option === null) {
      setSelectedProjectMap(null);
      return;
    }
    setSelectedProjectMap((prev) => {
      if (prev !== null && prev.size === 1 && prev.has(option.key)) {
        return null;
      }
      return new Map([[option.key, option.rawCwds]]);
    });
  };

  return {
    scopeFilter,
    accountOptions,
    projectOptions,
    selectedAccountKeys,
    selectedProjectKeys,
    hasActiveFilter: selectedAccountMap !== null || selectedProjectMap !== null,
    toggleAccount,
    toggleProject,
    resetAll: () => {
      setSelectedAccountMap(null);
      setSelectedProjectMap(null);
    },
  };
}

export function LunaMobileUsageScopeBar(props: {
  readonly accountOptions: readonly UsageAccountOption[];
  readonly projectOptions: readonly UsageProjectOption[];
  readonly selectedAccountKeys: ReadonlySet<string> | null;
  readonly selectedProjectKeys: ReadonlySet<string> | null;
  readonly hasActiveFilter: boolean;
  readonly onToggleAccount: (option: UsageAccountOption | null) => void;
  readonly onToggleProject: (option: UsageProjectOption | null) => void;
  readonly onReset: () => void;
}) {
  if (props.accountOptions.length === 0 && props.projectOptions.length === 0) {
    return null;
  }

  return (
    <View className="gap-2.5 rounded-[20px] border border-border-subtle bg-grouped-card px-3.5 py-3">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="text-xs font-t3-medium text-foreground-muted">按账号 / 项目筛选</Text>
        {props.hasActiveFilter ? (
          <Pressable accessibilityRole="button" onPress={props.onReset}>
            <Text className="text-xs font-t3-medium text-primary">重置筛选</Text>
          </Pressable>
        ) : null}
      </View>

      {props.accountOptions.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View className="flex-row items-center gap-1.5">
            <FilterChip
              label="全部账号"
              active={props.selectedAccountKeys === null}
              onPress={() => props.onToggleAccount(null)}
            />
            {props.accountOptions.map((option) => (
              <FilterChip
                key={option.key}
                label={option.label}
                active={props.selectedAccountKeys?.has(option.key) === true}
                onPress={() => props.onToggleAccount(option)}
              />
            ))}
          </View>
        </ScrollView>
      ) : null}

      {props.projectOptions.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View className="flex-row items-center gap-1.5">
            <FilterChip
              label="全部项目"
              active={props.selectedProjectKeys === null}
              onPress={() => props.onToggleProject(null)}
            />
            {props.projectOptions.map((option) => (
              <FilterChip
                key={option.key}
                label={option.label}
                active={props.selectedProjectKeys?.has(option.key) === true}
                onPress={() => props.onToggleProject(option)}
              />
            ))}
          </View>
        </ScrollView>
      ) : null}
    </View>
  );
}

export function LunaMobileUsageProjectSection(props: {
  readonly projects: readonly UsageProjectOption[];
  readonly selectedProjectKeys: ReadonlySet<string> | null;
  readonly metric: UsageChartMetric;
  readonly onToggleProject: (option: UsageProjectOption) => void;
}) {
  if (props.projects.length === 0) return null;

  return (
    <View className="gap-3 rounded-[24px] border-continuous bg-grouped-card p-4">
      <View className="flex-row items-baseline justify-between gap-2">
        <Text className="text-sm font-t3-medium text-foreground">按项目分布</Text>
        <Text className="text-xs text-foreground-muted">{props.projects.length} 个项目</Text>
      </View>

      <View className="gap-2">
        {props.projects.map((project) => {
          const selected = props.selectedProjectKeys?.has(project.key) === true;
          const share = props.metric === "cost" ? project.costShare : project.tokenShare;
          return (
            <Pressable
              key={project.key}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => props.onToggleProject(project)}
              className={
                selected
                  ? "gap-1 rounded-2xl border border-primary/50 bg-primary/10 px-3 py-2.5"
                  : "gap-1 rounded-2xl border border-border-subtle bg-card/70 px-3 py-2.5"
              }
            >
              <View className="flex-row items-baseline justify-between gap-2">
                <Text className="flex-1 text-sm font-t3-medium text-foreground" numberOfLines={1}>
                  {project.label}
                </Text>
                <Text className="text-sm font-t3-medium tabular-nums text-foreground">
                  {props.metric === "cost"
                    ? formatUsd(project.costUsd)
                    : formatTokens(project.totalTokens)}
                </Text>
              </View>
              <View className="flex-row items-center justify-between gap-2">
                <Text className="flex-1 text-xs text-foreground-muted" numberOfLines={1}>
                  {project.subtitle ?? ""}
                </Text>
                <Text className="text-xs tabular-nums text-foreground-muted">
                  {formatCount(project.sessions)} 会话 · {formatPercent(share)}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function FilterChip(props: {
  readonly label: string;
  readonly active: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: props.active }}
      onPress={props.onPress}
      className={
        props.active
          ? "rounded-full border border-primary bg-primary px-3 py-1"
          : "rounded-full border border-border-subtle bg-card px-3 py-1"
      }
    >
      <Text
        className={
          props.active
            ? "text-xs font-t3-medium text-primary-foreground"
            : "text-xs text-foreground-muted"
        }
        numberOfLines={1}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}
