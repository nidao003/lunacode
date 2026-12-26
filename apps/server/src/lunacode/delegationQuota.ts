import type { OrchestratorMcpProviderQuota } from "@t3tools/contracts/orchestratorMcp";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";

const TIGHT_QUOTA_USED_PERCENT = 80;

function isWindowActiveForModel(
  window: ServerProviderUsageWindow,
  now: number,
  model?: string,
): boolean {
  if (
    window.resetsAt !== undefined &&
    Number.isFinite(Date.parse(window.resetsAt)) &&
    Date.parse(window.resetsAt) <= now
  ) {
    return false;
  }
  if (model === undefined) return true;
  if (window.modelIds !== undefined && !window.modelIds.includes(model)) return false;
  if (window.providerIds !== undefined && !window.providerIds.includes(model.split("/")[0] ?? "")) {
    return false;
  }
  return true;
}

/**
 * Pure read-only evaluator over already-cached `ServerProvider.usageLimits`.
 * Performs zero network probes and avoids mutating any provider configuration.
 */
export function evaluateProviderDelegationQuota(
  provider: ServerProvider,
  now: number,
  model?: string,
): OrchestratorMcpProviderQuota {
  if (provider.usageLimits?.zeroSpendCap === true) {
    return {
      status: "exhausted",
      exhaustedWindowLabel: "Zero spend cap",
    };
  }

  const exhausted = exhaustedUsageWindow(provider, now, model);
  if (exhausted !== undefined) {
    return {
      status: "exhausted",
      maxUsedPercent: Math.round(exhausted.usedPercent),
      ...(exhausted.resetsAt ? { resetsAt: exhausted.resetsAt } : {}),
      exhaustedWindowLabel: exhausted.label,
    };
  }

  const activeWindows = (provider.usageLimits?.windows ?? []).filter((window) =>
    isWindowActiveForModel(window, now, model),
  );
  if (activeWindows.length === 0) {
    return { status: "unknown" };
  }

  let tightest = activeWindows[0]!;
  for (const window of activeWindows) {
    if (window.usedPercent > tightest.usedPercent) {
      tightest = window;
    }
  }
  const maxUsedPercent = Math.round(tightest.usedPercent);
  return {
    status: maxUsedPercent >= TIGHT_QUOTA_USED_PERCENT ? "tight" : "ok",
    maxUsedPercent,
    ...(tightest.resetsAt ? { resetsAt: tightest.resetsAt } : {}),
  };
}

function statusPriority(status: OrchestratorMcpProviderQuota["status"]): number {
  switch (status) {
    case "ok":
      return 0;
    case "unknown":
      return 1;
    case "tight":
      return 2;
    case "exhausted":
      return 3;
  }
}

export function formatQuotaExhaustedGuidance(input: {
  readonly targetProvider: ServerProvider;
  readonly targetModel?: string;
  readonly quota: OrchestratorMcpProviderQuota;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly now: number;
  readonly eligibleInstanceIds?: ReadonlySet<string>;
}): string {
  const targetName = input.targetProvider.displayName ?? String(input.targetProvider.instanceId);
  const windowPart = input.quota.exhaustedWindowLabel
    ? ` (${input.quota.exhaustedWindowLabel})`
    : "";
  const resetPart = input.quota.resetsAt ? ` Resets at ${input.quota.resetsAt}.` : "";

  const alternatives = input.providers
    .filter((candidate) => {
      if (candidate.instanceId === input.targetProvider.instanceId) return false;
      if (!candidate.enabled || !candidate.installed) return false;
      if (!isProviderAvailable(candidate)) return false;
      if (candidate.status === "error" || candidate.status === "disabled") return false;
      if (candidate.auth.status === "unauthenticated") return false;
      if (
        input.eligibleInstanceIds !== undefined &&
        !input.eligibleInstanceIds.has(candidate.instanceId)
      ) {
        return false;
      }
      return evaluateProviderDelegationQuota(candidate, input.now).status !== "exhausted";
    })
    .map((candidate) => ({
      provider: candidate,
      quota: evaluateProviderDelegationQuota(candidate, input.now),
    }))
    .sort((left, right) => {
      const rankDiff = statusPriority(left.quota.status) - statusPriority(right.quota.status);
      if (rankDiff !== 0) return rankDiff;
      return (left.quota.maxUsedPercent ?? 50) - (right.quota.maxUsedPercent ?? 50);
    })
    .slice(0, 3)
    .map(({ provider, quota }) => {
      const pct = quota.maxUsedPercent !== undefined ? ` (${quota.maxUsedPercent}% used)` : "";
      return `${provider.instanceId}${pct}`;
    });

  const suggestion =
    alternatives.length > 0
      ? ` Consider delegating to an available provider instance instead: ${alternatives.join(", ")}.`
      : " Check orchestrator_capabilities for available provider quotas or wait for quota reset.";

  return `Provider ${targetName} cached quota is exhausted${windowPart}.${resetPart}${suggestion}`;
}
