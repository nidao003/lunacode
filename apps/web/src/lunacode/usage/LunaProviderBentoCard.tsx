import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import type { DailyTotals, MergedUsage } from "@t3tools/shared/usageMerge";
import { useLocale } from "gt-react";
import { useState } from "react";

import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { Badge } from "../../components/ui/badge";
import { PROVIDER_PRESENTATION } from "../../components/usage/usageProviders";
import { cn } from "~/lib/utils";
import { LunaCountdownText } from "../LunaCountdownText";
import { maskAccountEmail, type LunaAccountInstanceSummary } from "../multiAccount.logic";
import {
  formatSubscriptionTierBadge,
  subscriptionTierBadgeClassName,
} from "../subscriptionTier.logic";
import {
  formatCompactResetCountdown,
  orderAccountWindows,
  shortenQuotaWindowLabel,
} from "../usageLimitsView.logic";
import { extractRecentWindowSummary } from "./lunaActivityHeatmap.logic";
import { LunaTokenActivityHeatmap } from "./LunaTokenActivityHeatmap";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

interface LunaProviderBentoCardProps {
  readonly provider: UsageProviderKind;
  readonly annualMerged: MergedUsage;
  readonly untilDay: string;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly accountSummaries: ReadonlyArray<LunaAccountInstanceSummary>;
  readonly maskEmails: boolean;
  readonly loading?: boolean | undefined;
}

function barToneClass(left: number): string {
  if (left <= 0) return "bg-destructive";
  if (left <= 20) return "bg-warning";
  return "bg-primary";
}

function WindowQuotaRow({
  window,
  accentColor,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly accentColor: string | null;
}) {
  const left = remainingPercent(window);
  const used = Math.round(window.usedPercent);

  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="truncate font-medium text-foreground">
          {shortenQuotaWindowLabel(window.label, window.kind, window.id)}
        </span>
        <LunaCountdownText
          className="shrink-0 text-2xs text-muted-foreground tabular-nums"
          emptyText="无重置时间"
          render={(nowMs) => {
            const compact = formatCompactResetCountdown(window, nowMs);
            return compact ? `${compact}后重置` : null;
          }}
        />
      </div>

      <div className="flex items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-1.5 tabular-nums">
          <span className="text-2xl font-semibold text-foreground">{left}%</span>
          <span className="text-2xs text-muted-foreground">剩余</span>
        </div>
        <span className="text-2xs text-muted-foreground tabular-nums">已用 {used}%</span>
      </div>

      <div className="h-2 w-full overflow-hidden rounded-full bg-muted/75">
        <div
          className={cn("h-full rounded-full transition-[width] duration-200", barToneClass(left))}
          style={{
            width: `${left}%`,
            ...(left > 20 && accentColor ? { backgroundColor: accentColor } : {}),
          }}
        />
      </div>
    </div>
  );
}

export function LunaProviderBentoCard({
  provider,
  annualMerged,
  untilDay,
  serverProviders,
  accountSummaries,
  maskEmails,
  loading = false,
}: LunaProviderBentoCardProps) {
  const locale = useLocale();
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [hoveredDay, setHoveredDay] = useState<string | null>(null);

  const presentation = PROVIDER_PRESENTATION[provider];
  const driverKind = presentation.driverKind;
  const matchingServerProviders = serverProviders.filter(
    (sp) => sp.enabled && sp.driver === driverKind,
  );
  const matchingAccounts = accountSummaries.filter((acc) => acc.driver === driverKind);

  const primaryWithLimits =
    matchingServerProviders.find((sp) => (sp.usageLimits?.windows?.length ?? 0) > 0) ??
    matchingServerProviders[0] ??
    null;

  const orderedWindows = primaryWithLimits?.usageLimits?.windows
    ? orderAccountWindows(primaryWithLimits.usageLimits.windows)
    : [];

  const resetCredits = primaryWithLimits?.usageLimits?.resetCredits;
  const resetExpiresSoon = (() => {
    if (!resetCredits?.nextExpiresAt) return false;
    const expiresMs = Date.parse(resetCredits.nextExpiresAt);
    const checkedMs = primaryWithLimits?.usageLimits?.checkedAt
      ? Date.parse(primaryWithLimits.usageLimits.checkedAt)
      : Number.NaN;
    if (Number.isNaN(expiresMs) || Number.isNaN(checkedMs)) return false;
    return expiresMs > checkedMs && expiresMs - checkedMs <= SEVEN_DAYS_MS;
  })();

  const providerTotals = annualMerged.providers.find((entry) => entry.provider === provider);
  const windowSummary = extractRecentWindowSummary({
    daily: annualMerged.daily as ReadonlyArray<
      Pick<DailyTotals, "day" | "totalTokens" | "costUsd" | "byProvider">
    >,
    untilDay,
    provider,
  });

  const activeDay = hoveredDay ?? selectedDay;
  const focusedDayEntry = activeDay
    ? windowSummary.last30Days.find((d) => d.day === activeDay)
    : null;
  const displayDayCost = focusedDayEntry ? focusedDayEntry.costUsd : windowSummary.latestDayCostUsd;
  const displayDayLabel = focusedDayEntry ? focusedDayEntry.day : "最近一天";

  const accentColor = normalizeProviderAccentColor(primaryWithLimits?.accentColor) ?? null;

  return (
    <div className="space-y-4" data-luna-provider-bento={provider}>
      {/* Top row: Quota + Token Metrics (left) & Account / Reset card (right) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.65fr)_minmax(16rem,1fr)]">
        <div className="flex flex-col justify-between gap-5 rounded-xl border border-border/70 bg-card/60 p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ProviderInstanceIcon
                driverKind={driverKind}
                displayName={presentation.label}
                accentColor={primaryWithLimits?.accentColor}
                acpRegistryIconUrl={primaryWithLimits?.iconUrl}
                size="compact"
              />
              <span className="text-sm font-semibold text-foreground">{presentation.label}</span>
            </div>
            {primaryWithLimits?.usageLimits?.checkedAt ? (
              <LunaCountdownText
                className="text-2xs text-muted-foreground tabular-nums"
                render={(nowMs) => {
                  const checkedMs = Date.parse(primaryWithLimits.usageLimits!.checkedAt);
                  if (Number.isNaN(checkedMs)) return null;
                  const mins = Math.max(0, Math.floor((nowMs - checkedMs) / 60_000));
                  return mins === 0 ? "刚刚更新" : `${mins} 分钟前更新`;
                }}
              />
            ) : null}
          </div>

          {orderedWindows.length > 0 ? (
            <div
              className={cn(
                "grid gap-4",
                orderedWindows.length > 1 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1",
              )}
            >
              {orderedWindows.slice(0, 4).map((win) => (
                <WindowQuotaRow key={win.id} window={win} accentColor={accentColor} />
              ))}
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-border/70 bg-background/40 px-3 py-2.5 text-xs text-muted-foreground">
              {primaryWithLimits?.usageLimits?.unavailable?.message ??
                "暂未读取到订阅配额窗口（仅展示本地日志统计；未开启或该来源按次计费）"}
            </div>
          )}

          <div className="grid grid-cols-3 gap-3 border-t border-border/60 pt-3">
            <div>
              <p className="text-2xs text-muted-foreground">近 1 天 Tokens</p>
              <p className="mt-0.5 text-lg font-semibold text-foreground tabular-nums">
                {formatTokens(windowSummary.latestDayTokens)}
              </p>
            </div>
            <div>
              <p className="text-2xs text-muted-foreground">30 天 Tokens</p>
              <p className="mt-0.5 text-lg font-semibold text-foreground tabular-nums">
                {formatTokens(windowSummary.last30DaysTokens)}
              </p>
            </div>
            <div>
              <p className="text-2xs text-muted-foreground">53 周累计 Tokens</p>
              <p className="mt-0.5 text-lg font-semibold text-foreground tabular-nums">
                {formatTokens(providerTotals?.totalTokens ?? windowSummary.last30DaysTokens)}
              </p>
            </div>
          </div>
        </div>

        {/* Account & Reset Credits Summary Card */}
        <div className="flex flex-col justify-between gap-3 rounded-xl border border-border/70 bg-card/60 p-4">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">账户与档位</h3>
              <Badge size="sm" variant="outline">
                {matchingAccounts.length > 0 ? `${matchingAccounts.length} 个实例` : "未配置实例"}
              </Badge>
            </div>

            {matchingAccounts.length === 0 ? (
              <p className="text-xs text-muted-foreground">暂无已启用的账号实例。</p>
            ) : (
              <div className="space-y-2">
                {matchingAccounts.slice(0, 3).map((account) => {
                  const tierBadge = formatSubscriptionTierBadge(account.authTypeLabel);
                  return (
                    <div
                      key={account.instanceId}
                      className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-foreground">
                          {account.displayName}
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
                      <div className="mt-0.5 flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                        <span className="truncate">
                          {account.accountEmail
                            ? maskEmails
                              ? maskAccountEmail(account.accountEmail)
                              : account.accountEmail
                            : account.authLabel}
                        </span>
                        {account.quotaBadges[0] ? (
                          <span className="shrink-0 tabular-nums">
                            {account.quotaBadges[0].label} {account.quotaBadges[0].remainingPercent}
                            %
                          </span>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
                {matchingAccounts.length > 3 ? (
                  <p className="text-2xs text-muted-foreground">
                    另有 {matchingAccounts.length - 3} 个同类实例（可在完整用量页「额度」查看全部）
                  </p>
                ) : null}
              </div>
            )}
          </div>

          {resetCredits ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/60 px-3 py-2 text-xs">
              <div>
                <p className="text-2xs text-muted-foreground">额度重置次数</p>
                {resetExpiresSoon ? (
                  <p className="text-3xs text-warning-foreground">7 天内有重置机会到期</p>
                ) : null}
              </div>
              <span className="text-base font-semibold text-foreground tabular-nums">
                {resetCredits.availableCount} 次
              </span>
            </div>
          ) : null}
        </div>
      </div>

      {/* Middle row: 30-day estimated cost bar chart + non-bill disclaimer */}
      <section className="rounded-xl border border-border/70 bg-card/60 p-4">
        <div className="grid grid-cols-1 items-center gap-4 md:grid-cols-[auto_minmax(0,1fr)_auto]">
          <div className="space-y-0.5">
            <p className="text-xs text-muted-foreground">成本估算</p>
            <p className="text-2xl font-semibold text-foreground tabular-nums">
              {formatUsd(windowSummary.last30DaysCostUsd, locale)}
            </p>
            <p className="text-2xs text-muted-foreground">最近 30 天</p>
          </div>

          <div
            className="flex h-16 items-end gap-1"
            onMouseLeave={() => setHoveredDay(null)}
            role="group"
            aria-label="近 30 天每日估算成本柱状图"
          >
            {windowSummary.last30Days.map((day) => {
              const ratio =
                windowSummary.max30DayCostUsd > 0 ? day.costUsd / windowSummary.max30DayCostUsd : 0;
              const heightPct = day.costUsd > 0 ? Math.max(8, Math.round(ratio * 100)) : 5;
              const isHighlighted = activeDay === day.day;
              return (
                <button
                  key={day.day}
                  type="button"
                  aria-label={`${day.day}：${formatUsd(day.costUsd, locale)}（${formatTokens(day.tokens)} Tokens）`}
                  onMouseEnter={() => setHoveredDay(day.day)}
                  onFocus={() => setHoveredDay(day.day)}
                  onClick={() => setSelectedDay((prev) => (prev === day.day ? null : day.day))}
                  className="group flex h-full flex-1 cursor-pointer items-end"
                >
                  <span
                    className={cn(
                      "w-full rounded-xs transition-colors",
                      day.costUsd <= 0
                        ? "bg-muted/50"
                        : isHighlighted
                          ? "bg-foreground"
                          : "bg-foreground/65 group-hover:bg-foreground",
                    )}
                    style={{ height: `${heightPct}%` }}
                  />
                </button>
              );
            })}
          </div>

          <div className="space-y-0.5 text-left md:text-right">
            <p className="text-xs text-muted-foreground tabular-nums">{displayDayLabel}</p>
            <p className="text-xl font-semibold text-foreground tabular-nums">
              {formatUsd(displayDayCost, locale)}
            </p>
            <p className="text-2xs text-muted-foreground">
              估算值 · 非账单
              {annualMerged.costQuality.unpricedShare > 0
                ? `（${formatPercent(1 - annualMerged.costQuality.unpricedShare)} 已计价）`
                : ""}
            </p>
          </div>
        </div>
      </section>

      {/* Bottom: 53-week token activity heatmap */}
      <LunaTokenActivityHeatmap
        daily={annualMerged.daily}
        untilDay={untilDay}
        provider={provider}
        lifetimeTokens={providerTotals?.totalTokens ?? null}
        loading={loading}
        title={`${presentation.label} Token 活动`}
      />
    </div>
  );
}
