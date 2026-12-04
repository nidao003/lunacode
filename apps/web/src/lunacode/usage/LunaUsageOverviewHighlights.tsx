import type { UsageProviderKind } from "@t3tools/contracts";
import { formatPercent, formatTokens } from "@t3tools/shared/usageFormat";
import type { MergedUsage } from "@t3tools/shared/usageMerge";

import { PROVIDER_ORDER, PROVIDER_PRESENTATION } from "../../components/usage/usageProviders";
import { LunaDonutChart } from "./LunaDonutChart";
import {
  buildProviderDonutSegments,
  buildTokenMixDonutSegments,
  computeOverallCacheHitRate,
  isolateProviderSelection,
} from "./lunaUsageAnalytics.logic";

export function LunaUsageOverviewHighlights({
  merged,
  metric,
  hiddenProviders,
  onChangeHiddenProviders,
}: {
  readonly merged: MergedUsage;
  readonly metric: "tokens" | "cost";
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly onChangeHiddenProviders: (next: ReadonlyArray<UsageProviderKind>) => void;
}) {
  if (merged.totalTokens <= 0 && merged.costUsd <= 0) {
    return null;
  }

  const cacheHitRate = computeOverallCacheHitRate(merged);
  const tokenMixSegments = buildTokenMixDonutSegments(merged);
  const providerSegments = buildProviderDonutSegments(merged, metric);
  const availableProviders = PROVIDER_ORDER.filter((provider) =>
    merged.providers.some((p) => p.provider === provider && (p.totalTokens > 0 || p.costUsd > 0)),
  );
  const isolatedProvider =
    hiddenProviders.size > 0 && availableProviders.length === 1 ? availableProviders[0] : null;

  return (
    <section className="flex flex-col gap-4" data-luna-usage-highlights="true">
      {cacheHitRate !== null ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-card/50 px-4 py-2.5 text-xs">
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">综合缓存命中率</span>
            <span
              className="text-sm font-semibold text-foreground tabular-nums"
              data-luna-usage-page-cache-hit="true"
            >
              {formatPercent(cacheHitRate)}
            </span>
          </div>
          <span className="text-muted-foreground tabular-nums">
            命中读取 {formatTokens(merged.cachedInputTokens)} / 总输入{" "}
            {formatTokens(
              merged.cachedInputTokens + merged.uncachedInputTokens + merged.cacheCreationTokens,
            )}
          </span>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <LunaDonutChart
          title="Token 构成"
          centerValue={formatTokens(merged.totalTokens)}
          centerLabel="合计"
          segments={tokenMixSegments}
          formatValue={formatTokens}
        />

        <LunaDonutChart
          title="按 Provider 分布"
          subtitle={isolatedProvider ? "再次点击恢复全部" : "点一项只看它"}
          centerValue={formatTokens(merged.totalTokens)}
          centerLabel={isolatedProvider ? PROVIDER_PRESENTATION[isolatedProvider].label : "总用量"}
          segments={providerSegments}
          formatValue={formatTokens}
          selectedKey={isolatedProvider}
          onSelectKey={(provider) =>
            onChangeHiddenProviders(
              isolateProviderSelection(
                hiddenProviders,
                provider as UsageProviderKind,
                availableProviders.length > 0 ? availableProviders : PROVIDER_ORDER,
              ),
            )
          }
        />
      </div>
    </section>
  );
}
