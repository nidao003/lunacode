import {
  isFlowDefinitionFile,
  parseFlowSpecSafe,
} from "@t3tools/client-runtime/lunacode/workflow-flow";
import type { OrchestrationV2DelegationRole } from "@t3tools/contracts/orchestrationV2";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import type { WorkflowDefinitionFile, WorkflowSummary } from "@t3tools/contracts/workflow";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";

const TIGHT_QUOTA_USED_PERCENT = 80;

export interface DelegationRoleOption {
  readonly value: OrchestrationV2DelegationRole;
  readonly label: string;
  readonly hint: string;
}

export const DELEGATION_ROLES: ReadonlyArray<DelegationRoleOption> = [
  { value: "implementation", label: "实现", hint: "编写代码与功能改动" },
  { value: "research", label: "调研", hint: "只读排查与源码定位" },
  { value: "review", label: "评审", hint: "检查回归与边界风险" },
  { value: "test", label: "测试", hint: "编写并运行自动化测试" },
  { value: "design", label: "设计", hint: "梳理方案与接口契约" },
  { value: "general", label: "通用", hint: "按任务目标自由执行" },
];

export interface CachedProviderQuotaSummary {
  readonly status: "ok" | "tight" | "exhausted" | "unknown";
  readonly maxUsedPercent?: number;
  readonly resetsAt?: string;
  readonly label: string;
  readonly badgeVariant: "success" | "warning" | "destructive" | "secondary";
}

function isWindowActiveForModel(
  window: ServerProviderUsageWindow,
  nowMs: number,
  model?: string,
): boolean {
  if (
    window.resetsAt !== undefined &&
    Number.isFinite(Date.parse(window.resetsAt)) &&
    Date.parse(window.resetsAt) <= nowMs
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
 * Reads already-cached `ServerProvider.usageLimits` only (zero network probing, zero auto-switch).
 */
export function evaluateCachedProviderQuota(
  provider: ServerProvider,
  nowMs: number,
  model?: string,
): CachedProviderQuotaSummary {
  if (provider.usageLimits?.zeroSpendCap === true) {
    return {
      status: "exhausted",
      label: "零配额上限 · 已耗尽",
      badgeVariant: "destructive",
    };
  }

  const exhausted = exhaustedUsageWindow(provider, nowMs, model);
  if (exhausted !== undefined) {
    return {
      status: "exhausted",
      maxUsedPercent: Math.round(exhausted.usedPercent),
      ...(exhausted.resetsAt ? { resetsAt: exhausted.resetsAt } : {}),
      label: "已耗尽 · 建议切换",
      badgeVariant: "destructive",
    };
  }

  const activeWindows = (provider.usageLimits?.windows ?? []).filter((window) =>
    isWindowActiveForModel(window, nowMs, model),
  );
  if (activeWindows.length === 0) {
    return {
      status: "unknown",
      label: "未报告额度",
      badgeVariant: "secondary",
    };
  }

  let tightest = activeWindows[0]!;
  for (const window of activeWindows) {
    if (window.usedPercent > tightest.usedPercent) {
      tightest = window;
    }
  }
  const maxUsedPercent = Math.round(tightest.usedPercent);
  if (maxUsedPercent >= TIGHT_QUOTA_USED_PERCENT) {
    return {
      status: "tight",
      maxUsedPercent,
      ...(tightest.resetsAt ? { resetsAt: tightest.resetsAt } : {}),
      label: `偏紧 ${maxUsedPercent}%`,
      badgeVariant: "warning",
    };
  }

  const remaining = Math.max(0, 100 - maxUsedPercent);
  return {
    status: "ok",
    maxUsedPercent,
    ...(tightest.resetsAt ? { resetsAt: tightest.resetsAt } : {}),
    label: `剩余 ${remaining}%`,
    badgeVariant: "success",
  };
}

export interface DelegationProviderCandidate {
  readonly provider: ServerProvider;
  readonly displayName: string;
  readonly defaultModelSlug: string;
  readonly quota: CachedProviderQuotaSummary;
}

function quotaSortRank(status: CachedProviderQuotaSummary["status"]): number {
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

export function buildDelegationProviderCandidates(
  providers: ReadonlyArray<ServerProvider>,
  nowMs: number,
  preferredInstanceId?: string | null,
): ReadonlyArray<DelegationProviderCandidate> {
  const candidates = providers
    .filter(
      (provider) =>
        provider.enabled &&
        provider.installed &&
        isProviderAvailable(provider) &&
        provider.status !== "error" &&
        provider.status !== "disabled" &&
        provider.auth.status !== "unauthenticated" &&
        provider.models.length > 0,
    )
    .map((provider) => {
      const defaultModel =
        provider.models.find((candidate) => candidate.isDefault) ?? provider.models[0]!;
      return {
        provider,
        displayName: provider.displayName ?? provider.instanceId,
        defaultModelSlug: defaultModel.slug,
        quota: evaluateCachedProviderQuota(provider, nowMs, defaultModel.slug),
      };
    });

  return [...candidates].sort((left, right) => {
    const rankDiff = quotaSortRank(left.quota.status) - quotaSortRank(right.quota.status);
    if (rankDiff !== 0) return rankDiff;
    if (preferredInstanceId) {
      const leftPreferred = left.provider.instanceId === preferredInstanceId;
      const rightPreferred = right.provider.instanceId === preferredInstanceId;
      if (leftPreferred !== rightPreferred) return leftPreferred ? -1 : 1;
    }
    return left.displayName.localeCompare(right.displayName);
  });
}

export interface EnrichedWorkflowChoice {
  readonly name: string;
  readonly version: number;
  readonly description: string | null;
  readonly botCount: number;
  readonly botLabels: ReadonlyArray<string>;
}

export function enrichWorkflowChoices(
  workflows: ReadonlyArray<WorkflowSummary>,
  definitionFiles: ReadonlyArray<Pick<WorkflowDefinitionFile, "name" | "source">>,
): ReadonlyArray<EnrichedWorkflowChoice> {
  const specsByName = new Map<string, ReturnType<typeof parseFlowSpecSafe>>();
  for (const file of definitionFiles) {
    if (!isFlowDefinitionFile(file.name)) continue;
    const parsed = parseFlowSpecSafe(file.source);
    if (!parsed.ok) continue;
    if (!specsByName.has(parsed.spec.name)) {
      specsByName.set(parsed.spec.name, parsed);
    }
  }

  return workflows.map((workflow) => {
    const parsed = specsByName.get(workflow.name);
    if (!parsed || !parsed.ok) {
      return {
        name: workflow.name,
        version: workflow.version,
        description: workflow.triggers.length > 0 ? workflow.triggers.join(" · ") : null,
        botCount: 0,
        botLabels: [],
      };
    }
    const botEntries = Object.values(parsed.spec.bots);
    return {
      name: workflow.name,
      version: workflow.version,
      description: parsed.spec.description ?? (workflow.triggers.join(" · ") || null),
      botCount: botEntries.length,
      botLabels: botEntries.map((bot) => bot.label),
    };
  });
}
