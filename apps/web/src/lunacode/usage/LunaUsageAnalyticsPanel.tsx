import { useAtomValue } from "@effect/atom-react";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import {
  enumerateDays,
  enumerateHourStarts,
  formatCount,
  formatPercent,
  formatTokens,
  formatUsd,
  makeWindow,
} from "@t3tools/shared/usageFormat";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { useNavigate } from "@tanstack/react-router";
import { ExternalLinkIcon } from "lucide-react";
import { useState } from "react";
import { useGT, useLocale } from "gt-react";

import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { UsageProviderChart } from "../../components/usage/UsageProviderChart";
import { PROVIDER_ORDER, PROVIDER_PRESENTATION } from "../../components/usage/usageProviders";
import { usePrimarySettings } from "../../hooks/useSettings";
import { useVisibleThreadShells } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { useUsage } from "../../state/usage";
import { resolveHour12 } from "../../timestampFormat";
import { maskAccountEmail, summarizeAccountInstances } from "../multiAccount.logic";
import {
  formatSubscriptionTierBadge,
  subscriptionTierBadgeClassName,
} from "../subscriptionTier.logic";
import { LunaDonutChart } from "./LunaDonutChart";
import { LunaProviderBentoCard } from "./LunaProviderBentoCard";
import { LunaSparkline } from "./LunaSparkline";
import { LunaTokenActivityHeatmap } from "./LunaTokenActivityHeatmap";
import { LunaUsageProjectBreakdown } from "./LunaUsageProjectBreakdown";
import {
  LunaUsageScopeControls,
  useLunaUsageScopeOptions,
  useLunaUsageScopeState,
} from "./LunaUsageScopeControls";
import {
  buildProviderDonutSegments,
  buildTokenMixDonutSegments,
  computeOverallCacheHitRate,
  extractSparklinePoints,
  isolateProviderSelection,
  summarizeLocalThreadMetrics,
} from "./lunaUsageAnalytics.logic";
import { cn } from "~/lib/utils";

const EMBEDDED_WINDOWS = [
  { days: 1, label: "24 小时" },
  { days: 7, label: "7 天" },
  { days: 30, label: "30 天" },
  { days: 90, label: "90 天" },
] as const;

const HEATMAP_WINDOW_DAYS = 371;
const NO_HIDDEN_PROVIDERS: ReadonlySet<UsageProviderKind> = new Set();

export function LunaUsageAnalyticsPanel({
  embedded = true,
}: {
  readonly embedded?: boolean | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const navigate = useNavigate();
  const hour12 = usePrimarySettings((settings) => resolveHour12(settings.timestampFormat));
  const [windowDays, setWindowDays] = useState<number>(7);
  const [hiddenProviders, setHiddenProviders] = useState<ReadonlySet<UsageProviderKind>>(
    () => new Set(),
  );
  const [selectedBentoProvider, setSelectedBentoProvider] = useState<UsageProviderKind | "all">(
    "all",
  );
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [maskEmails, setMaskEmails] = useState(false);
  const scopeState = useLunaUsageScopeState();

  // Anchor wall-clock time at mount so minute ticks do not re-render charts and heatmaps.
  const [anchorMs] = useState(() => Date.now());
  const anchorDate = new Date(anchorMs);

  const windowInput = makeWindow(windowDays, anchorDate, windowDays === 1 ? "hour" : "day");
  const heatmapWindow = makeWindow(HEATMAP_WINDOW_DAYS, anchorDate, "day");
  const { merged, selectedEnvironments, shown, isPartial, refresh } = useUsage(
    windowInput,
    null,
    hiddenProviders,
    scopeState.scopeFilter,
  );
  const annualUsage = useUsage(heatmapWindow, null, NO_HIDDEN_PROVIDERS, scopeState.scopeFilter);
  const annualMerged = annualUsage.shown?.merged ?? annualUsage.merged;
  const annualUntilDay = annualUsage.shown?.window.untilDay ?? heatmapWindow.untilDay;

  const effectiveMerged = shown?.merged ?? merged;
  const shownWindow = shown?.window ?? windowInput;
  const resolution = shownWindow.resolution === "hour" ? "hour" : "day";

  const { accountOptions, projectOptions } = useLunaUsageScopeOptions({
    environments: selectedEnvironments,
    merged: effectiveMerged,
    hiddenProviders,
    maskEmails,
  });

  const threads = useVisibleThreadShells();
  const presentationsWithProviders = useAtomValue(
    environmentPresentations.presentationsWithProvidersAtom,
  );
  const settings = usePrimarySettings((s) => s);

  const allServerProviders = [...presentationsWithProviders.values()].flatMap(
    (entry) => entry.serverConfig?.providers ?? [],
  );
  const accountSummaries = summarizeAccountInstances({
    providerInstances: settings.providerInstances,
    serverProviders: allServerProviders,
    now: anchorMs,
  }).filter((item) => item.enabled);

  const windowSinceMs = windowDays <= 0 ? 0 : anchorMs - windowDays * 24 * 60 * 60 * 1000;
  const localMetrics = summarizeLocalThreadMetrics(threads, windowSinceMs);

  const cacheHitRate = computeOverallCacheHitRate(effectiveMerged);
  const tokenMixSegments = buildTokenMixDonutSegments(effectiveMerged);
  const providerSegments = buildProviderDonutSegments(effectiveMerged, "tokens");
  const sparklinePoints = extractSparklinePoints(effectiveMerged, resolution);

  const activeProviders = PROVIDER_ORDER.filter((provider) =>
    effectiveMerged.providers.some((p) => p.provider === provider && p.totalTokens > 0),
  );
  const bentoProviders = PROVIDER_ORDER.filter(
    (provider) =>
      annualMerged.providers.some((p) => p.provider === provider && p.totalTokens > 0) ||
      effectiveMerged.providers.some((p) => p.provider === provider && p.totalTokens > 0) ||
      accountSummaries.some((acc) => acc.driver === PROVIDER_PRESENTATION[provider].driverKind),
  );
  const resolvedBentoProvider: UsageProviderKind | "all" =
    selectedBentoProvider !== "all" && bentoProviders.includes(selectedBentoProvider)
      ? selectedBentoProvider
      : "all";

  const isolatedProvider =
    hiddenProviders.size > 0 && activeProviders.length === 1 ? activeProviders[0] : null;

  const days = enumerateDays(shownWindow.sinceDay, shownWindow.untilDay);
  const hours =
    shownWindow.sinceTime === undefined || shownWindow.untilTime === undefined
      ? []
      : enumerateHourStarts(shownWindow.sinceTime, shownWindow.untilTime);

  const handleRefresh = () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    void Promise.all([refresh(windowInput), annualUsage.refresh(heatmapWindow)]).finally(() =>
      setIsRefreshing(false),
    );
  };

  const handleToggleProvider = (provider: UsageProviderKind) => {
    const candidateProviders = activeProviders.length > 0 ? activeProviders : PROVIDER_ORDER;
    const nextHidden = isolateProviderSelection(hiddenProviders, provider, candidateProviders);
    setHiddenProviders(new Set(nextHidden));
  };

  return (
    <div className="space-y-5" data-luna-usage-analytics-panel="true">
      {embedded ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {resolvedBentoProvider === "all" ? (
              <>
                {EMBEDDED_WINDOWS.map((opt) => (
                  <Button
                    key={opt.days}
                    size="xs"
                    variant={windowDays === opt.days ? "secondary" : "outline"}
                    onClick={() => setWindowDays(opt.days)}
                  >
                    {opt.label}
                  </Button>
                ))}
                {hiddenProviders.size > 0 ? (
                  <Button size="xs" variant="ghost" onClick={() => setHiddenProviders(new Set())}>
                    查看全部 Provider
                  </Button>
                ) : null}
              </>
            ) : (
              <span className="text-xs text-muted-foreground">
                单 Provider 视图（配额 · 30 天成本估算 · 53 周活动）
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {isPartial || annualUsage.isPartial ? (
              <Badge size="sm" variant="outline">
                统计扫描中
              </Badge>
            ) : null}
            <Button
              size="xs"
              variant="outline"
              disabled={isRefreshing}
              onClick={handleRefresh}
              aria-label={gt`Refresh usage`}
            >
              <RefreshIcon size="sm" refreshing={isRefreshing} />
              <span>刷新</span>
            </Button>
            <Button size="xs" variant="outline" onClick={() => void navigate({ to: "/usage" })}>
              <ExternalLinkIcon className="size-3.5" />
              <span>完整用量页</span>
            </Button>
          </div>
        </div>
      ) : null}

      {/* Bento source switcher: 总览 | Codex | Claude Code | Antigravity | ... */}
      <LunaUsageScopeControls
        accountOptions={accountOptions}
        projectOptions={projectOptions}
        selectedAccountKeys={scopeState.selectedAccountKeys}
        selectedProjectKeys={scopeState.selectedProjectKeys}
        metric="tokens"
        onChangeAccounts={scopeState.setSelectedAccountKeys}
        onChangeProjects={scopeState.setSelectedProjects}
        onReset={scopeState.resetScopeFilters}
      />

      {bentoProviders.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="tablist"
          aria-label="切换用量来源视图"
        >
          <button
            type="button"
            role="tab"
            aria-selected={resolvedBentoProvider === "all"}
            data-luna-usage-bento-tab="all"
            onClick={() => setSelectedBentoProvider("all")}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors",
              resolvedBentoProvider === "all"
                ? "border-foreground/30 bg-accent font-medium text-foreground"
                : "border-border/70 bg-background/60 text-muted-foreground hover:text-foreground",
            )}
          >
            <span>总览</span>
          </button>

          {bentoProviders.map((provider) => {
            const presentation = PROVIDER_PRESENTATION[provider];
            const isSelected = resolvedBentoProvider === provider;
            return (
              <button
                key={provider}
                type="button"
                role="tab"
                aria-selected={isSelected}
                data-luna-usage-bento-tab={provider}
                onClick={() => setSelectedBentoProvider(provider)}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors",
                  isSelected
                    ? "border-foreground/30 bg-accent font-medium text-foreground"
                    : "border-border/70 bg-background/60 text-muted-foreground hover:text-foreground",
                )}
              >
                <ProviderInstanceIcon
                  driverKind={presentation.driverKind}
                  displayName={presentation.label}
                  className="size-3.5 shrink-0"
                  iconClassName="size-3"
                />
                <span>{presentation.label}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      {resolvedBentoProvider !== "all" ? (
        <LunaProviderBentoCard
          provider={resolvedBentoProvider}
          annualMerged={annualMerged}
          untilDay={annualUntilDay}
          serverProviders={allServerProviders}
          accountSummaries={accountSummaries}
          maskEmails={maskEmails}
          loading={annualUsage.isPartial}
        />
      ) : (
        <>
          <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="flex flex-col justify-between gap-2 rounded-xl border border-border/70 bg-card/60 p-3.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-2xs text-muted-foreground">Token 合计</p>
                  <p className="mt-1 text-2xl font-semibold text-foreground tabular-nums">
                    {formatTokens(effectiveMerged.totalTokens)}
                  </p>
                </div>
                <LunaSparkline values={sparklinePoints} />
              </div>
              <p className="text-3xs text-muted-foreground tabular-nums">
                {formatCount(effectiveMerged.records, locale)} 次请求
              </p>
            </div>

            <div className="flex flex-col justify-between gap-2 rounded-xl border border-border/70 bg-card/60 p-3.5">
              <div>
                <p className="text-2xs text-muted-foreground">API 折算金额</p>
                <p className="mt-1 text-2xl font-semibold text-foreground tabular-nums">
                  {formatUsd(effectiveMerged.costUsd, locale)}
                </p>
              </div>
              <p className="text-3xs text-muted-foreground tabular-nums">
                估算值 · 非账单 · 已计价{" "}
                {formatPercent(1 - effectiveMerged.costQuality.unpricedShare)}
              </p>
            </div>

            <div className="flex flex-col justify-between gap-2 rounded-xl border border-border/70 bg-card/60 p-3.5">
              <div>
                <p className="text-2xs text-muted-foreground">缓存命中率</p>
                <p
                  className="mt-1 text-2xl font-semibold text-foreground tabular-nums"
                  data-luna-cache-hit-rate="true"
                >
                  {cacheHitRate === null ? "--" : formatPercent(cacheHitRate)}
                </p>
              </div>
              <p className="text-3xs text-muted-foreground tabular-nums">
                读取 {formatTokens(effectiveMerged.cachedInputTokens)} · 节省{" "}
                {formatUsd(effectiveMerged.costQuality.cacheSavingsUsd, locale)}
              </p>
            </div>

            <div className="flex flex-col justify-between gap-2 rounded-xl border border-border/70 bg-card/60 p-3.5">
              <div>
                <p className="text-2xs text-muted-foreground">扫描会话数</p>
                <p className="mt-1 text-2xl font-semibold text-foreground tabular-nums">
                  {formatCount(effectiveMerged.sessions, locale)}
                </p>
              </div>
              <p className="text-3xs text-muted-foreground tabular-nums">
                近 {windowDays === 1 ? "24 小时" : `${windowDays} 天`}本地 CLI 与对话日志
              </p>
            </div>

            <div className="flex flex-col justify-between gap-1 rounded-xl border border-border/70 bg-card/40 p-3.5">
              <p className="text-2xs text-muted-foreground">本地活跃会话</p>
              <p className="text-xl font-semibold text-foreground tabular-nums">
                {localMetrics.activeThreads}
              </p>
              <p className="text-3xs text-muted-foreground">窗口内有更新的本地会话</p>
            </div>

            <div className="flex flex-col justify-between gap-1 rounded-xl border border-border/70 bg-card/40 p-3.5">
              <p className="text-2xs text-muted-foreground">子代理委派</p>
              <p className="text-xl font-semibold text-foreground tabular-nums">
                {localMetrics.delegatedThreads}
              </p>
              <p className="text-3xs text-muted-foreground">含单次委派与多 Bot 节点</p>
            </div>

            <div className="flex flex-col justify-between gap-1 rounded-xl border border-border/70 bg-card/40 p-3.5">
              <p className="text-2xs text-muted-foreground">失败 / 限流</p>
              <p className="text-xl font-semibold text-foreground tabular-nums">
                {localMetrics.failedThreads} / {localMetrics.rateLimitedThreads}
              </p>
              <p className="text-3xs text-muted-foreground">错误中止 vs 配额触顶</p>
            </div>

            <div className="flex flex-col justify-between gap-1 rounded-xl border border-border/70 bg-card/40 p-3.5">
              <p className="text-2xs text-muted-foreground">已启用账号</p>
              <p className="text-xl font-semibold text-foreground tabular-nums">
                {accountSummaries.length}
              </p>
              <p className="text-3xs text-muted-foreground">多账号独立凭据实例</p>
            </div>
          </section>

          <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <LunaDonutChart
              title="Token 构成"
              subtitle={`${formatCount(effectiveMerged.records, locale)} 次请求`}
              centerValue={formatTokens(effectiveMerged.totalTokens)}
              centerLabel="合计"
              segments={tokenMixSegments}
              formatValue={formatTokens}
            />

            <LunaDonutChart
              title="按 Provider"
              subtitle={isolatedProvider ? "再次点击恢复全部" : "点一项只看它"}
              centerValue={formatTokens(effectiveMerged.totalTokens)}
              centerLabel={
                isolatedProvider ? PROVIDER_PRESENTATION[isolatedProvider].label : "总用量"
              }
              segments={providerSegments}
              formatValue={formatTokens}
              selectedKey={isolatedProvider}
              onSelectKey={(key) => handleToggleProvider(key as UsageProviderKind)}
            />
          </section>

          <section className="rounded-xl border border-border/70 bg-card/60 p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="text-sm font-medium text-foreground">
                {resolution === "hour" ? "24 小时趋势" : `近 ${windowDays} 天趋势`}
              </h3>
              <span className="text-2xs text-muted-foreground">按 Token 分 Provider 堆叠</span>
            </div>
            <UsageProviderChart
              providers={activeProviders}
              days={days}
              daily={effectiveMerged.daily}
              hours={hours}
              hourly={effectiveMerged.hourly}
              metric="tokens"
              referenceTime={shownWindow.untilTime}
              resolution={resolution}
              timeZone={shownWindow.timeZone}
              hour12={hour12}
            />
          </section>

          <LunaTokenActivityHeatmap
            daily={annualMerged.daily}
            untilDay={annualUntilDay}
            provider={isolatedProvider ?? "all"}
            loading={annualUsage.isPartial}
            title={
              isolatedProvider
                ? `${PROVIDER_PRESENTATION[isolatedProvider].label} Token 活动`
                : "Token 活动"
            }
          />

          <LunaUsageProjectBreakdown
            projects={projectOptions}
            selectedProjectKeys={scopeState.selectedProjectKeys}
            metric="tokens"
            onToggleProject={scopeState.toggleProjectSelection}
          />

          <section className="rounded-xl border border-border/70 bg-card/60 p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="text-sm font-medium text-foreground">按账号状态与缓存配额</h3>
              <Button size="xs" variant="ghost" onClick={() => setMaskEmails((prev) => !prev)}>
                {maskEmails ? "显示邮箱" : "隐藏邮箱"}
              </Button>
            </div>
            {accountSummaries.length === 0 ? (
              <p className="text-xs text-muted-foreground">暂未配置已启用的账号实例。</p>
            ) : (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {accountSummaries.map((account) => {
                  const tierBadge = formatSubscriptionTierBadge(account.authTypeLabel);
                  const primaryQuota = account.quotaBadges[0] ?? null;
                  return (
                    <div
                      key={account.instanceId}
                      className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-background/70 px-3 py-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                          <ProviderInstanceIcon
                            driverKind={account.driver}
                            displayName={account.displayName}
                            className="size-4 shrink-0"
                            iconClassName="size-3.5"
                          />
                          <span className="truncate">{account.displayName}</span>
                        </span>
                        {tierBadge ? (
                          <span
                            className={cn(
                              "shrink-0 rounded border px-1.5 py-0.5 text-3xs font-medium",
                              subscriptionTierBadgeClassName(tierBadge.tone),
                            )}
                          >
                            {tierBadge.shortLabel}
                          </span>
                        ) : null}
                      </div>
                      {account.accountEmail ? (
                        <span className="truncate text-2xs text-muted-foreground">
                          {maskEmails
                            ? maskAccountEmail(account.accountEmail)
                            : account.accountEmail}
                        </span>
                      ) : null}
                      <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                        <span>{account.authLabel}</span>
                        {primaryQuota ? (
                          <Badge size="sm" variant="outline">
                            <span className="tabular-nums">
                              {primaryQuota.label} {primaryQuota.remainingPercent}%
                            </span>
                          </Badge>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
