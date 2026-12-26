import type { UsageProviderKind } from "@t3tools/contracts/usage";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { MergedUsage } from "@t3tools/shared/usageMerge";
import { PROVIDER_ORDER, PROVIDER_PRESENTATION } from "../../components/usage/usageProviders";

export interface LunaDonutSegment {
  readonly key: string;
  readonly label: string;
  readonly value: number;
  readonly share: number;
  readonly color: string;
  readonly secondaryLabel?: string | undefined;
}

export interface LunaLocalThreadMetrics {
  readonly activeThreads: number;
  readonly delegatedThreads: number;
  readonly failedThreads: number;
  readonly rateLimitedThreads: number;
}

const TOKEN_MIX_COLORS = {
  cacheRead: "#3b82f6",
  cacheWrite: "#b45309",
  uncachedInput: "#9333ea",
  output: "#10b981",
} as const;

export function computeOverallCacheHitRate(
  merged: Pick<MergedUsage, "cachedInputTokens" | "uncachedInputTokens" | "cacheCreationTokens">,
): number | null {
  const denominator =
    merged.cachedInputTokens + merged.uncachedInputTokens + merged.cacheCreationTokens;
  if (denominator <= 0) return null;
  return merged.cachedInputTokens / denominator;
}

export function buildTokenMixDonutSegments(
  merged: Pick<
    MergedUsage,
    | "cachedInputTokens"
    | "cacheCreationTokens"
    | "uncachedInputTokens"
    | "outputTokens"
    | "reasoningTokens"
  >,
): ReadonlyArray<LunaDonutSegment> {
  const raw = [
    {
      key: "cacheRead",
      label: "缓存读取",
      value: merged.cachedInputTokens,
      color: TOKEN_MIX_COLORS.cacheRead,
    },
    {
      key: "cacheWrite",
      label: "缓存写入",
      value: merged.cacheCreationTokens,
      color: TOKEN_MIX_COLORS.cacheWrite,
    },
    {
      key: "uncachedInput",
      label: "未缓存输入",
      value: merged.uncachedInputTokens,
      color: TOKEN_MIX_COLORS.uncachedInput,
    },
    {
      key: "output",
      label: "输出",
      value: merged.outputTokens,
      color: TOKEN_MIX_COLORS.output,
      secondaryLabel: merged.reasoningTokens > 0 ? "含推理" : undefined,
    },
  ];
  const total = raw.reduce((sum, entry) => sum + entry.value, 0);
  if (total <= 0) return [];
  return raw
    .filter((entry) => entry.value > 0)
    .map((entry) => ({
      ...entry,
      share: entry.value / total,
    }));
}

export function buildProviderDonutSegments(
  merged: Pick<MergedUsage, "providers">,
  metric: "tokens" | "cost",
): ReadonlyArray<LunaDonutSegment> {
  const entries = merged.providers
    .map((entry) => ({
      provider: entry.provider,
      value: metric === "cost" ? entry.costUsd : entry.totalTokens,
      share: metric === "cost" ? entry.costShare : entry.tokenShare,
    }))
    .filter((entry) => entry.value > 0);
  const total = entries.reduce((sum, entry) => sum + entry.value, 0);
  if (total <= 0) return [];

  return entries
    .toSorted(
      (left, right) =>
        right.value - left.value ||
        PROVIDER_ORDER.indexOf(left.provider) - PROVIDER_ORDER.indexOf(right.provider),
    )
    .map((entry) => ({
      key: entry.provider,
      label: PROVIDER_PRESENTATION[entry.provider]?.label ?? entry.provider,
      value: entry.value,
      share: entry.share > 0 ? entry.share : entry.value / total,
      color: PROVIDER_PRESENTATION[entry.provider]?.color ?? "#64748b",
    }));
}

export function extractSparklinePoints(
  merged: Pick<MergedUsage, "daily" | "hourly">,
  resolution: "day" | "hour",
): ReadonlyArray<number> {
  const series = resolution === "hour" ? merged.hourly : merged.daily;
  return series.map((bucket) => bucket.totalTokens);
}

export function isolateProviderSelection(
  currentHidden: ReadonlySet<UsageProviderKind>,
  clickedProvider: UsageProviderKind,
  availableProviders: ReadonlyArray<UsageProviderKind>,
): ReadonlyArray<UsageProviderKind> {
  const visibleCount = availableProviders.filter((p) => !currentHidden.has(p)).length;
  const isAlreadyIsolated = visibleCount === 1 && !currentHidden.has(clickedProvider);
  if (isAlreadyIsolated) {
    return [];
  }
  return availableProviders.filter((p) => p !== clickedProvider);
}

export function summarizeLocalThreadMetrics(
  threads: ReadonlyArray<
    Pick<
      EnvironmentThreadShell,
      "deletedAt" | "updatedAt" | "delegatedFrom" | "lineage" | "runtime"
    >
  >,
  sinceMs: number,
): LunaLocalThreadMetrics {
  let activeThreads = 0;
  let delegatedThreads = 0;
  let failedThreads = 0;
  let rateLimitedThreads = 0;

  for (const thread of threads) {
    if (thread.deletedAt !== null) continue;
    const updatedMs = Date.parse(thread.updatedAt);
    if (sinceMs > 0 && !Number.isNaN(updatedMs) && updatedMs < sinceMs) {
      continue;
    }
    activeThreads += 1;
    if (thread.delegatedFrom !== null || thread.lineage.relationshipToParent === "subagent") {
      delegatedThreads += 1;
    }
    if (thread.runtime?.status === "failed") {
      if (thread.runtime.lastErrorClass === "usage_limit") {
        rateLimitedThreads += 1;
      } else {
        failedThreads += 1;
      }
    }
  }

  return {
    activeThreads,
    delegatedThreads,
    failedThreads,
    rateLimitedThreads,
  };
}
