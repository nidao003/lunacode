import type { RunId } from "@t3tools/contracts/baseSchemas";
import {
  type LunaAutoCompactionConfig,
  type LunaAutoCompactionFuseReason,
  type LunaAutoCompactionRule,
  resolveLunaAutoCompactionForDriver,
} from "@t3tools/contracts/lunaAutoCompaction";
import {
  isCompactionCommandMessage,
  isListedThreadLineage,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { derivePendingBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";

export interface PendingCompactionVerification {
  readonly providerThreadId: string;
  readonly compactionMessageId: string;
  readonly beforeTokens: number;
  readonly dispatchedAtMs: number;
}

export interface AutoCompactionRuntimeRecord {
  readonly providerThreadId: string | null;
  readonly autoCompactCount: number;
  readonly lastCompactedAtMs: number | null;
  readonly lastBeforeTokens: number | null;
  readonly lastAfterTokens: number | null;
  readonly fuseTrippedReason: LunaAutoCompactionFuseReason | null;
  readonly fuseTrippedMessage: string | null;
  readonly pendingVerification: PendingCompactionVerification | null;
}

export const EMPTY_AUTO_COMPACTION_RECORD: AutoCompactionRuntimeRecord = {
  providerThreadId: null,
  autoCompactCount: 0,
  lastCompactedAtMs: null,
  lastBeforeTokens: null,
  lastAfterTokens: null,
  fuseTrippedReason: null,
  fuseTrippedMessage: null,
  pendingVerification: null,
};

export type AutoCompactionRecords = Pick<
  OrchestrationV2ThreadProjection,
  | "thread"
  | "runs"
  | "messages"
  | "providerThreads"
  | "providerTurns"
  | "runtimeRequests"
  | "turnItems"
  | "contextTransfers"
>;

export type AutoCompactionDecision =
  | {
      readonly kind: "noop";
      readonly nextRecord: AutoCompactionRuntimeRecord;
    }
  | {
      readonly kind: "trip_fuse";
      readonly reason: LunaAutoCompactionFuseReason;
      readonly message: string;
      readonly nextRecord: AutoCompactionRuntimeRecord;
    }
  | {
      readonly kind: "compact";
      readonly runId: RunId;
      readonly providerThreadId: string;
      readonly usedTokens: number;
      readonly effectiveThreshold: number;
      readonly nextRecord: AutoCompactionRuntimeRecord;
    };

export function resolveAutoCompactionThreshold(
  config: Pick<LunaAutoCompactionRule, "thresholdPercent" | "thresholdTokens">,
  maxTokens: number | null | undefined,
): number {
  if (typeof maxTokens === "number" && Number.isFinite(maxTokens) && maxTokens > 0) {
    const percentTokens = Math.round((maxTokens * config.thresholdPercent) / 100);
    return Math.max(10_000, Math.min(percentTokens, config.thresholdTokens));
  }
  return config.thresholdTokens;
}

function providerSupportsCompactCommand(
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "slashCommands">>,
  instanceId: string,
): boolean {
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  return provider?.slashCommands.some((command) => command.name === "compact") ?? false;
}

function latestProviderThreadUsage(
  providerTurns: AutoCompactionRecords["providerTurns"],
  providerThreadId: string,
) {
  let latest: (typeof providerTurns)[number]["tokenUsage"] | undefined;
  let latestUpdatedAtMs = Number.NEGATIVE_INFINITY;
  let latestOrdinal = Number.NEGATIVE_INFINITY;
  for (const turn of providerTurns) {
    if (turn.providerThreadId !== providerThreadId || turn.tokenUsage === undefined) continue;
    const updatedAtMs = Date.parse(turn.tokenUsage.updatedAt);
    const comparableMs = Number.isFinite(updatedAtMs) ? updatedAtMs : 0;
    if (
      latest === undefined ||
      comparableMs > latestUpdatedAtMs ||
      (comparableMs === latestUpdatedAtMs && turn.ordinal >= latestOrdinal)
    ) {
      latest = turn.tokenUsage;
      latestUpdatedAtMs = comparableMs;
      latestOrdinal = turn.ordinal;
    }
  }
  return latest;
}

function latestCompletedCompactionAfterTokenCount(
  turnItems: AutoCompactionRecords["turnItems"],
  providerThreadId: string,
  sinceMs: number,
): number | null {
  let matched: number | null = null;
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const item of turnItems) {
    if (item.type !== "compaction" || item.status !== "completed") continue;
    if (item.providerThreadId !== null && item.providerThreadId !== providerThreadId) continue;
    const updatedMs = DateTime.toEpochMillis(item.updatedAt);
    if (updatedMs + 1_000 < sinceMs) continue;
    if (typeof item.afterTokenCount === "number" && Number.isFinite(item.afterTokenCount)) {
      if (updatedMs >= latestMs) {
        matched = item.afterTokenCount;
        latestMs = updatedMs;
      }
    }
  }
  return matched;
}

function verifyPendingCompaction(input: {
  readonly record: AutoCompactionRuntimeRecord;
  readonly config: LunaAutoCompactionRule;
  readonly providerThreadId: string;
  readonly effectiveThreshold: number;
  readonly latestUsedTokens: number | null;
  readonly latestUsageUpdatedAtMs: number | null;
  readonly latestMessageIsCompact: boolean;
  readonly turnItems: AutoCompactionRecords["turnItems"];
}): AutoCompactionRuntimeRecord {
  const pending = input.record.pendingVerification;
  if (!pending || pending.providerThreadId !== input.providerThreadId) {
    return input.record;
  }

  const itemAfterTokens = latestCompletedCompactionAfterTokenCount(
    input.turnItems,
    input.providerThreadId,
    pending.dispatchedAtMs,
  );
  let measuredAfterTokens: number | null = itemAfterTokens;
  if (
    measuredAfterTokens === null &&
    !input.latestMessageIsCompact &&
    input.latestUsedTokens !== null &&
    input.latestUsageUpdatedAtMs !== null &&
    input.latestUsageUpdatedAtMs >= pending.dispatchedAtMs
  ) {
    measuredAfterTokens = input.latestUsedTokens;
  }

  if (measuredAfterTokens === null) {
    return input.record;
  }

  const gainPercent =
    pending.beforeTokens > 0
      ? ((pending.beforeTokens - measuredAfterTokens) / pending.beforeTokens) * 100
      : 0;

  const baseUpdated: AutoCompactionRuntimeRecord = {
    ...input.record,
    lastBeforeTokens: pending.beforeTokens,
    lastAfterTokens: measuredAfterTokens,
    pendingVerification: null,
  };

  if (
    measuredAfterTokens >= input.effectiveThreshold &&
    gainPercent < input.config.minGainPercent
  ) {
    const roundedGain = Math.max(0, Math.round(gainPercent));
    return {
      ...baseUpdated,
      fuseTrippedReason: "low_gain",
      fuseTrippedMessage: `自动压缩后上下文仅减少 ${roundedGain}%（${pending.beforeTokens.toLocaleString("en-US")} -> ${measuredAfterTokens.toLocaleString("en-US")} tokens），可能存在无法压缩的图片或固定提示词，已自动熔断。`,
    };
  }

  return baseUpdated;
}

export function evaluateAutoCompaction(input: {
  readonly config: LunaAutoCompactionConfig;
  readonly records: AutoCompactionRecords;
  readonly providers: ReadonlyArray<
    Pick<ServerProvider, "instanceId" | "slashCommands"> & {
      readonly driver?: ProviderDriverKind | undefined;
    }
  >;
  readonly currentRecord: AutoCompactionRuntimeRecord | null;
  readonly nowMs: number;
}): AutoCompactionDecision {
  const baseRecord = input.currentRecord ?? EMPTY_AUTO_COMPACTION_RECORD;
  const { config, records, providers, nowMs } = input;
  const {
    thread,
    runs,
    messages,
    providerThreads,
    providerTurns,
    runtimeRequests,
    turnItems,
    contextTransfers,
  } = records;

  const activeProviderThread = providerThreads.find(
    (candidate) => candidate.id === thread.activeProviderThreadId,
  );
  const matchedProvider = providers.find(
    (candidate) => candidate.instanceId === thread.providerInstanceId,
  );
  const effectiveConfig = resolveLunaAutoCompactionForDriver(
    config,
    matchedProvider?.driver ?? activeProviderThread?.driver ?? null,
  );

  // Switching provider thread or rebuilding native session starts a clean fuse slate.
  let workingRecord =
    activeProviderThread !== undefined &&
    baseRecord.providerThreadId !== null &&
    baseRecord.providerThreadId !== activeProviderThread.id
      ? {
          ...EMPTY_AUTO_COMPACTION_RECORD,
          providerThreadId: activeProviderThread.id,
        }
      : {
          ...baseRecord,
          providerThreadId: activeProviderThread?.id ?? baseRecord.providerThreadId,
        };

  if (!effectiveConfig.enabled) {
    return { kind: "noop", nextRecord: workingRecord };
  }

  if (thread.id.startsWith("luna-disc:")) {
    return { kind: "noop", nextRecord: workingRecord };
  }
  if (thread.deletedAt !== null || thread.archivedAt !== null) {
    return { kind: "noop", nextRecord: workingRecord };
  }
  if (thread.settledAt !== null || thread.settledOverride === "settled") {
    return { kind: "noop", nextRecord: workingRecord };
  }
  if (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs) {
    return { kind: "noop", nextRecord: workingRecord };
  }
  if (!isListedThreadLineage(thread.lineage)) {
    return { kind: "noop", nextRecord: workingRecord };
  }

  const latestRun = runs
    .filter((run) => run.status !== "cancelled" || run.startedAt !== null)
    .reduce<(typeof runs)[number] | null>(
      (latest, run) => (latest === null || run.ordinal > latest.ordinal ? run : latest),
      null,
    );
  if (latestRun?.status !== "completed" || latestRun.completedAt === null) {
    return { kind: "noop", nextRecord: workingRecord };
  }

  const latestMessage = messages.find((candidate) => candidate.id === latestRun.userMessageId);
  if (latestMessage === undefined) {
    return { kind: "noop", nextRecord: workingRecord };
  }

  if (
    activeProviderThread === undefined ||
    activeProviderThread.id !== latestRun.providerThreadId ||
    activeProviderThread.providerInstanceId !== thread.providerInstanceId ||
    latestRun.providerInstanceId !== thread.providerInstanceId
  ) {
    return { kind: "noop", nextRecord: workingRecord };
  }

  const latestUsage = latestProviderThreadUsage(providerTurns, activeProviderThread.id);
  const usedTokens = latestUsage?.usedTokens ?? 0;
  const effectiveThreshold = resolveAutoCompactionThreshold(
    effectiveConfig,
    latestUsage?.maxTokens,
  );
  const latestUsageUpdatedAtMs =
    latestUsage?.updatedAt !== undefined && Number.isFinite(Date.parse(latestUsage.updatedAt))
      ? Date.parse(latestUsage.updatedAt)
      : null;
  const latestMessageIsCompact = isCompactionCommandMessage(latestMessage);

  workingRecord = verifyPendingCompaction({
    record: workingRecord,
    config: effectiveConfig,
    providerThreadId: activeProviderThread.id,
    effectiveThreshold,
    latestUsedTokens: usedTokens > 0 ? usedTokens : null,
    latestUsageUpdatedAtMs,
    latestMessageIsCompact,
    turnItems,
  });

  if (workingRecord.fuseTrippedReason !== null) {
    return { kind: "noop", nextRecord: workingRecord };
  }

  // Never chain two compactions back-to-back on the same idle boundary.
  if (latestMessageIsCompact) {
    return { kind: "noop", nextRecord: workingRecord };
  }

  if (
    runtimeRequests.some((request) => request.status === "pending") ||
    contextTransfers.some(
      (transfer) =>
        transfer.type === "merge_back" &&
        transfer.targetThreadId === thread.id &&
        transfer.status === "pending",
    ) ||
    derivePendingBackgroundWork({
      latestRun,
      runs,
      providerThreads,
      turnItems: turnItems.filter(
        (item) => item.type !== "subagent" || item.origin !== "app_owned",
      ),
      activeProviderThreadId: thread.activeProviderThreadId,
    }).length > 0
  ) {
    return { kind: "noop", nextRecord: workingRecord };
  }

  if (!providerSupportsCompactCommand(providers, thread.providerInstanceId)) {
    return { kind: "noop", nextRecord: workingRecord };
  }

  if (usedTokens < effectiveThreshold) {
    return { kind: "noop", nextRecord: workingRecord };
  }

  if (workingRecord.autoCompactCount >= effectiveConfig.maxConsecutiveFailsafe) {
    const message = `当前会话已自动压缩 ${workingRecord.autoCompactCount} 次，继续压缩易导致上下文细节失真，已暂停自动压缩，建议一键新建接力会话。`;
    return {
      kind: "trip_fuse",
      reason: "max_compactions",
      message,
      nextRecord: {
        ...workingRecord,
        fuseTrippedReason: "max_compactions",
        fuseTrippedMessage: message,
      },
    };
  }

  if (
    workingRecord.lastCompactedAtMs !== null &&
    nowMs - workingRecord.lastCompactedAtMs < effectiveConfig.cooldownSeconds * 1000
  ) {
    return { kind: "noop", nextRecord: workingRecord };
  }

  return {
    kind: "compact",
    runId: latestRun.id,
    providerThreadId: activeProviderThread.id,
    usedTokens,
    effectiveThreshold,
    nextRecord: {
      ...workingRecord,
      autoCompactCount: workingRecord.autoCompactCount + 1,
      lastCompactedAtMs: nowMs,
      pendingVerification: {
        providerThreadId: activeProviderThread.id,
        compactionMessageId: `luna-auto-compact:${thread.id}:${latestRun.id}`,
        beforeTokens: usedTokens,
        dispatchedAtMs: nowMs,
      },
    },
  };
}
