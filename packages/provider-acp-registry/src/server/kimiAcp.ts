import type { OrchestrationV2ProviderFailure } from "@t3tools/contracts/orchestrationV2";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { directoryCandidateNames } from "@t3tools/shared/directoryEntries";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as EffectAcpSchema from "effect-acp/compat";

/** ACP error code Kimi Code returns when its single-turn slot is occupied. */
export const KIMI_AGENT_BUSY_CODE = "turn.agent_busy";

export function kimiPermissionMode(runtimeMode: RuntimeMode): string {
  switch (runtimeMode) {
    case "full-access":
    case "auto":
      return "auto";
    case "auto-accept-edits":
      return "yolo";
    case "approval-required":
      return "default";
  }
}

export function kimiRuntimeModeForSessionMode(modeId: string): RuntimeMode | undefined {
  switch (modeId) {
    case "auto":
      return "full-access";
    case "yolo":
      return "auto-accept-edits";
    case "default":
    case "plan":
      return "approval-required";
    default:
      return undefined;
  }
}

const NATIVE_SESSION_ID = /^[\w-]+$/;
const READ_CHUNK_BYTES = 65_536;
const AGENT_STARTED_ORIGIN_KINDS = new Set(["task", "cron_job", "cron_missed", "system_trigger"]);

const KimiTurnEnded = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literal("turn.ended"),
    agentId: Schema.Literal("main"),
    turnId: Schema.optional(Schema.Number),
    reason: Schema.String,
    stopReason: Schema.optional(Schema.String),
    continuation: Schema.optional(Schema.String),
    error: Schema.optional(
      Schema.Struct({
        code: Schema.optional(Schema.String),
        message: Schema.optional(Schema.String),
        retryable: Schema.optional(Schema.Boolean),
      }),
    ),
  }),
);
const decodeTurnEnded = Schema.decodeUnknownOption(KimiTurnEnded);
type KimiTurnEnded = typeof KimiTurnEnded.Type;

const KimiTurnPrompt = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literal("turn.prompt"),
    agentId: Schema.Literal("main"),
    turnId: Schema.optional(Schema.Number),
    promptOnly: Schema.optional(Schema.Boolean),
    origin: Schema.optional(
      Schema.Struct({
        kind: Schema.optional(Schema.String),
      }),
    ),
  }),
);
const decodeTurnPrompt = Schema.decodeUnknownOption(KimiTurnPrompt);

const KimiTaskEvent = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literals(["task.started", "task.terminated"]),
    agentId: Schema.Literal("main"),
    info: Schema.Struct({
      taskId: Schema.String,
      status: Schema.optional(Schema.String),
    }),
  }),
);
const decodeTaskEvent = Schema.decodeUnknownOption(KimiTaskEvent);

class KimiTurnNotEnded extends Schema.TaggedError<KimiTurnNotEnded>()("KimiTurnNotEnded", {}) {}

const noOutcome = (_result: EffectAcpSchema.PromptResponse) =>
  Effect.succeed<OrchestrationV2ProviderFailure | undefined>(undefined);

function turnFailure(ended: KimiTurnEnded): OrchestrationV2ProviderFailure | undefined {
  if (ended.reason !== "failed") return undefined;
  const code = ended.error?.code;
  return makeProviderFailure({
    message: ended.error?.message ?? "Kimi stopped this turn because of an error.",
    code: code ?? null,
    class:
      code === "provider.rate_limit"
        ? "usage_limit"
        : code === "provider.connection_error"
          ? "transport_error"
          : "provider_error",
    retryable: ended.error?.retryable ?? null,
  });
}

interface KimiSessionMonitorState {
  readonly sessionId: string;
  readonly semaphore: Semaphore.Semaphore;
  wirePath: string | undefined;
  offset: bigint;
  readonly activeTaskIds: Set<string>;
  readonly openWakeTurnIds: Set<number>;
  unindexedWakeOpen: boolean;
  pendingWakeFromTask: boolean;
  continuationPendingTurn: boolean;
}

function applyWireLineToMonitorState(state: KimiSessionMonitorState, line: string): void {
  if (line.includes('"task.started"') || line.includes('"task.terminated"')) {
    const taskEvent = decodeTaskEvent(line);
    if (Option.isSome(taskEvent)) {
      if (taskEvent.value.type === "task.started") {
        state.activeTaskIds.add(taskEvent.value.info.taskId);
      } else {
        state.activeTaskIds.delete(taskEvent.value.info.taskId);
        if (taskEvent.value.info.status !== "killed") {
          state.pendingWakeFromTask = true;
        }
      }
      return;
    }
  }
  if (line.includes('"turn.prompt"')) {
    const prompt = decodeTurnPrompt(line);
    if (Option.isSome(prompt)) {
      state.pendingWakeFromTask = false;
      const originKind = prompt.value.origin?.kind;
      if (
        prompt.value.promptOnly !== true &&
        originKind !== undefined &&
        AGENT_STARTED_ORIGIN_KINDS.has(originKind)
      ) {
        if (prompt.value.turnId !== undefined) {
          state.openWakeTurnIds.add(prompt.value.turnId);
        } else {
          state.unindexedWakeOpen = true;
        }
      }
      return;
    }
  }
  if (line.includes('"turn.ended"')) {
    const ended = decodeTurnEnded(line);
    if (Option.isSome(ended)) {
      if (ended.value.turnId !== undefined) {
        state.openWakeTurnIds.delete(ended.value.turnId);
      }
      state.unindexedWakeOpen = false;
      state.pendingWakeFromTask = false;
      state.continuationPendingTurn = ended.value.continuation === "turn";
    }
  }
}

/**
 * Watches Kimi Code's `wire.jsonl` for prompt outcomes, active background tasks, and
 * agent-initiated wake turns so ACP sessions stay alive until background work finishes.
 */
export const makeKimiSessionMonitor = Effect.fn("KimiSessionMonitor.make")(function* (
  configuredHome: string | undefined,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sessionsDirectory = path.join(
    configuredHome || path.join(yield* HostProcess.HomeDirectory, ".kimi-code"),
    "sessions",
  );
  const sessions = new Map<string, KimiSessionMonitorState>();

  const wirePath = (workspace: string, sessionId: string) =>
    path.join(sessionsDirectory, workspace, sessionId, "agents", "main", "wire.jsonl");

  const findWire = (sessionId: string) =>
    fileSystem.readDirectoryEntries(sessionsDirectory).pipe(
      Effect.map(directoryCandidateNames),
      Effect.flatMap((workspaces) =>
        Effect.findFirst(workspaces, (workspace) =>
          fileSystem.exists(wirePath(workspace, sessionId)),
        ),
      ),
      Effect.map(Option.map((workspace) => wirePath(workspace, sessionId))),
      Effect.orElseSucceed(() => Option.none<string>()),
    );

  const readCompleteLinesFrom = (filePath: string, offset: bigint) =>
    Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fileSystem.open(filePath, { flag: "r" });
        const chunks: Array<Uint8Array> = [];
        let position = offset;
        while (true) {
          const chunk = yield* file.readAlloc(READ_CHUNK_BYTES, { position });
          if (Option.isNone(chunk) || chunk.value.length === 0) break;
          chunks.push(chunk.value);
          position += BigInt(chunk.value.length);
        }
        const bytes = Buffer.concat(chunks);
        const complete = bytes.lastIndexOf(0x0a) + 1;
        return {
          nextOffset: offset + BigInt(complete),
          lines: complete === 0 ? [] : bytes.subarray(0, complete).toString("utf8").split("\n"),
        };
      }),
    );

  const ensureState = Effect.fn("KimiSessionMonitor.ensureState")(function* (sessionId: string) {
    const existing = sessions.get(sessionId);
    if (existing !== undefined) return existing;
    const before = yield* findWire(sessionId);
    const initialOffset = Option.isSome(before)
      ? yield* fileSystem.stat(before.value).pipe(
          Effect.map((info) => info.size),
          Effect.orElseSucceed(() => 0n),
        )
      : 0n;
    const created: KimiSessionMonitorState = {
      sessionId,
      semaphore: Semaphore.makeUnsafe(1),
      wirePath: Option.isSome(before) ? before.value : undefined,
      offset: initialOffset,
      activeTaskIds: new Set(),
      openWakeTurnIds: new Set(),
      unindexedWakeOpen: false,
      pendingWakeFromTask: false,
      continuationPendingTurn: false,
    };
    sessions.set(sessionId, created);
    return created;
  });

  const syncState = (state: KimiSessionMonitorState) =>
    state.semaphore.withPermits(1)(
      Effect.gen(function* () {
        if (state.wirePath === undefined) {
          const found = yield* findWire(state.sessionId);
          if (Option.isNone(found)) return;
          state.wirePath = found.value;
        }
        const sizeOption = yield* fileSystem.stat(state.wirePath).pipe(
          Effect.map((info) => Option.some(info.size)),
          Effect.orElseSucceed(() => Option.none<bigint>()),
        );
        if (Option.isNone(sizeOption)) return;
        if (sizeOption.value < state.offset) {
          state.offset = 0n;
          state.activeTaskIds.clear();
          state.openWakeTurnIds.clear();
          state.unindexedWakeOpen = false;
          state.pendingWakeFromTask = false;
          state.continuationPendingTurn = false;
        }
        if (sizeOption.value === state.offset) return;
        const { nextOffset, lines } = yield* readCompleteLinesFrom(
          state.wirePath,
          state.offset,
        ).pipe(Effect.orElseSucceed(() => ({ nextOffset: state.offset, lines: [] as string[] })));
        state.offset = nextOffset;
        for (const line of lines) {
          applyWireLineToMonitorState(state, line);
        }
      }),
    );

  const watchPromptOutcome = Effect.fn("KimiTurnOutcome.watch")(function* (sessionId: string) {
    if (!NATIVE_SESSION_ID.test(sessionId)) return noOutcome;
    const state = yield* ensureState(sessionId);
    const before =
      state.wirePath !== undefined ? Option.some(state.wirePath) : yield* findWire(sessionId);
    if (Option.isSome(before)) {
      state.wirePath = before.value;
    }
    const startOffset = Option.isSome(before)
      ? yield* fileSystem.stat(before.value).pipe(
          Effect.map((info) => info.size),
          Effect.orElseSucceed(() => 0n),
        )
      : 0n;

    return Effect.fn("KimiTurnOutcome.check")(function* (result: EffectAcpSchema.PromptResponse) {
      if (result.stopReason !== "end_turn") return undefined;
      // A new session's log can first appear with its first prompt.
      const wire = Option.isSome(before) ? before : yield* findWire(sessionId);
      if (Option.isNone(wire)) return undefined;
      state.wirePath = wire.value;
      let offset = startOffset;
      let ended: KimiTurnEnded | undefined;
      // Each poll decodes only the complete lines appended since the last one.
      const readAppended = Effect.gen(function* () {
        const { nextOffset, lines } = yield* readCompleteLinesFrom(wire.value, offset);
        offset = nextOffset;
        for (const line of lines) {
          if (!line.includes('"turn.ended"')) continue;
          const record = decodeTurnEnded(line);
          if (Option.isSome(record)) ended = record.value;
        }
        if (ended === undefined) return yield* new KimiTurnNotEnded();
        return ended;
      });
      // Kimi writes `turn.ended` on a microtask after it answers the prompt.
      return yield* readAppended.pipe(
        Effect.retry({
          times: 40,
          schedule: Schedule.spaced("50 millis"),
          while: (error) => error._tag === "KimiTurnNotEnded",
        }),
        Effect.map(turnFailure),
        Effect.catch(() =>
          Effect.logWarning("Kimi's session log has no outcome for this turn.").pipe(
            Effect.as(undefined),
          ),
        ),
      );
    });
  });

  const hasPendingReply = (sessionId: string): Effect.Effect<boolean> => {
    if (!NATIVE_SESSION_ID.test(sessionId)) return Effect.succeed(false);
    const state = sessions.get(sessionId);
    if (state === undefined) return Effect.succeed(false);
    return syncState(state).pipe(
      Effect.map(
        () =>
          state.openWakeTurnIds.size > 0 ||
          state.unindexedWakeOpen ||
          state.pendingWakeFromTask ||
          state.continuationPendingTurn,
      ),
    );
  };

  const hasPendingBackgroundWork = (sessionId: string): Effect.Effect<boolean> => {
    if (!NATIVE_SESSION_ID.test(sessionId)) return Effect.succeed(false);
    const state = sessions.get(sessionId);
    if (state === undefined) return Effect.succeed(false);
    return syncState(state).pipe(
      Effect.map(
        () =>
          state.activeTaskIds.size > 0 ||
          state.openWakeTurnIds.size > 0 ||
          state.unindexedWakeOpen ||
          state.pendingWakeFromTask ||
          state.continuationPendingTurn,
      ),
    );
  };

  const disposeSession = (sessionId: string) => {
    sessions.delete(sessionId);
  };

  return {
    watchPromptOutcome,
    hasPendingBackgroundWork,
    hasPendingReply,
    disposeSession,
  } as const;
});

/**
 * Kimi Code (2.5.3, 2.6.1) answers a failed turn with `end_turn` and no error. Its main
 * agent's `wire.jsonl` records the real outcome, so the check reads the `turn.ended`
 * this prompt appended.
 */
export const makeKimiPromptOutcomeWatch = Effect.fn("KimiTurnOutcome.make")(function* (
  configuredHome: string | undefined,
) {
  return (yield* makeKimiSessionMonitor(configuredHome)).watchPromptOutcome;
});
