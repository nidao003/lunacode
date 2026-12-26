import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  LunaAutoCompactionConfig,
  LunaAutoCompactionGetResult,
  LunaAutoCompactionResetFuseResult,
  LunaAutoCompactionSaveResult,
  LunaAutoCompactionError,
} from "@t3tools/contracts/lunaAutoCompaction";
import { IDLE_COMPACTION_TEXT } from "@t3tools/contracts/orchestrationV2";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { evaluateAutoCompaction } from "./autoCompactionLogic.ts";
import { makeLunaAutoCompactionStore } from "./autoCompactionStore.ts";

export interface LunaAutoCompactionServiceShape {
  readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  readonly getState: (
    threadId?: ThreadId,
  ) => Effect.Effect<LunaAutoCompactionGetResult, LunaAutoCompactionError>;
  readonly saveConfig: (
    config: LunaAutoCompactionConfig,
  ) => Effect.Effect<LunaAutoCompactionSaveResult, LunaAutoCompactionError>;
  readonly resetFuse: (threadId: ThreadId) => Effect.Effect<LunaAutoCompactionResetFuseResult>;
}

export class LunaAutoCompactionService extends Context.Service<
  LunaAutoCompactionService,
  LunaAutoCompactionServiceShape
>()("t3/lunacode/autoCompactionService/LunaAutoCompactionService") {}

const makeLunaAutoCompactionService = Effect.gen(function* () {
  const store = yield* makeLunaAutoCompactionStore;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;

  const evaluateCompletedRun = Effect.fn("LunaAutoCompactionService.evaluateCompletedRun")(
    function* (threadId: ThreadId, _completedRunId: RunId) {
      const config = yield* store.getConfig;
      const settings = yield* serverSettings.getSettings;
      const providers = yield* providerRegistry.getProviders;
      const currentRecord = yield* store.getRuntimeRecord(threadId);
      const records = yield* projections.getThreadRecords(
        threadId,
        [
          "runs",
          "messages",
          "providerThreads",
          "providerTurns",
          "runtimeRequests",
          "turnItems",
          "contextTransfers",
        ],
        {
          turnItemStatuses: ["pending", "running", "waiting"],
          runStatuses: ["preparing", "starting", "running", "rolled_back"],
          includeLatestRun: true,
          runtimeRequestStatuses: ["pending"],
          contextTransferStatuses: ["pending"],
        },
      );
      const compactionTurnItems =
        currentRecord?.pendingVerification != null
          ? (yield* projections.getThreadRecords(threadId, ["turnItems"], {
              turnItemTypes: ["compaction"],
            })).turnItems
          : [];
      const mergedTurnItems =
        compactionTurnItems.length === 0
          ? records.turnItems
          : [...records.turnItems, ...compactionTurnItems];

      if (
        !resolveProjectProviderInstanceEnabled(
          settings,
          records.thread.projectId,
          records.thread.providerInstanceId,
        )
      ) {
        return;
      }

      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const decision = evaluateAutoCompaction({
        config,
        records: { ...records, turnItems: mergedTurnItems },
        providers,
        currentRecord,
        nowMs,
      });

      yield* store.setRuntimeRecord(threadId, decision.nextRecord);

      if (decision.kind === "trip_fuse") {
        yield* Effect.logWarning("luna auto-compaction fuse tripped", {
          threadId,
          reason: decision.reason,
          message: decision.message,
        });
        return;
      }

      if (decision.kind !== "compact") {
        return;
      }

      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`luna:auto-compact:${threadId}:${decision.runId}`),
        messageId: MessageId.make(`luna-auto-compact:${threadId}:${decision.runId}`),
        threadId,
        text: IDLE_COMPACTION_TEXT,
        attachments: [],
        createdBy: "agent",
        creationSource: "server",
        dispatchMode: { type: "start_immediately" },
      });
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("luna auto-compaction evaluation failed", { threadId, cause }),
        ),
      ),
  );

  const handleFailedAutoCompactionRun = Effect.fn(
    "LunaAutoCompactionService.handleFailedAutoCompactionRun",
  )(
    function* (threadId: ThreadId, runId: RunId) {
      const currentRecord = yield* store.getRuntimeRecord(threadId);
      if (currentRecord === null || currentRecord.pendingVerification === null) return;
      const run = yield* projections.getRun(threadId, runId);
      if (!run || !run.userMessageId.startsWith("luna-auto-compact:")) return;
      yield* store.setRuntimeRecord(threadId, {
        ...currentRecord,
        pendingVerification: null,
        fuseTrippedReason: "error",
        fuseTrippedMessage: "自动压缩执行失败或被中断，已暂停自动重试以避免循环消耗。",
      });
    },
    () => Effect.void,
  );

  const start: LunaAutoCompactionServiceShape["start"] = Effect.fn(
    "LunaAutoCompactionService.start",
  )(function* () {
    const evaluators = yield* FiberMap.make<ThreadId>();
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
        if (event.type !== "run.updated") return Effect.void;
        if (event.payload.status === "completed") {
          return FiberMap.run(
            evaluators,
            event.threadId,
            evaluateCompletedRun(event.threadId, event.payload.id),
          );
        }
        if (event.payload.status === "failed" || event.payload.status === "interrupted") {
          return handleFailedAutoCompactionRun(event.threadId, event.payload.id);
        }
        return Effect.void;
      }),
    );
  });

  const getState: LunaAutoCompactionServiceShape["getState"] = Effect.fn(
    "LunaAutoCompactionService.getState",
  )(function* (threadId) {
    const config = yield* store.getConfig;
    const threadState = threadId === undefined ? null : yield* store.getPublicThreadState(threadId);
    return { config, threadState };
  });

  const saveConfig: LunaAutoCompactionServiceShape["saveConfig"] = (nextConfig) =>
    store.saveConfig(nextConfig).pipe(Effect.map((config) => ({ config })));

  const resetFuse: LunaAutoCompactionServiceShape["resetFuse"] = (threadId) =>
    store.resetThreadFuse(threadId).pipe(Effect.map((reset) => ({ reset })));

  return {
    start,
    getState,
    saveConfig,
    resetFuse,
  } satisfies LunaAutoCompactionServiceShape;
});

export const layer = Layer.effect(LunaAutoCompactionService, makeLunaAutoCompactionService);

export const makeStandaloneAutoCompactionRpcFallback = Effect.gen(function* () {
  const store = yield* makeLunaAutoCompactionStore;
  return {
    getState: Effect.fn("LunaAutoCompactionFallback.getState")(function* (threadId?: ThreadId) {
      const config = yield* store.getConfig;
      const threadState =
        threadId === undefined ? null : yield* store.getPublicThreadState(threadId);
      return { config, threadState };
    }),
    saveConfig: (nextConfig: LunaAutoCompactionConfig) =>
      store.saveConfig(nextConfig).pipe(Effect.map((config) => ({ config }))),
    resetFuse: (threadId: ThreadId) =>
      store.resetThreadFuse(threadId).pipe(Effect.map((reset) => ({ reset }))),
  };
});
