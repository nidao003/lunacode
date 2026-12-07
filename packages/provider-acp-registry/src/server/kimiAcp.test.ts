import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import {
  kimiPermissionMode,
  kimiRuntimeModeForSessionMode,
  makeKimiPromptOutcomeWatch,
  makeKimiSessionMonitor,
  KIMI_AGENT_BUSY_CODE,
} from "./kimiAcp.ts";

const SESSION_ID = "session_06abd65a-ab8c-4f7a-a504-9b105fc7cd0d";
const endTurn = { stopReason: "end_turn" } as const;
// KIMI_AGENT_BUSY_CODE must stay in sync with Kimi Code's ACP error code so T3's
// promptFailure handler and isAgentBusyPromptError both recognise it correctly.
it("KIMI_AGENT_BUSY_CODE matches the ACP error code Kimi Code emits", () => {
  assert.strictEqual(KIMI_AGENT_BUSY_CODE, "turn.agent_busy");
});

it("maps T3 runtime modes to Kimi ACP permission modes and back", () => {
  assert.strictEqual(kimiPermissionMode("full-access"), "auto");
  assert.strictEqual(kimiPermissionMode("auto"), "auto");
  assert.strictEqual(kimiPermissionMode("auto-accept-edits"), "yolo");
  assert.strictEqual(kimiPermissionMode("approval-required"), "default");

  assert.strictEqual(kimiRuntimeModeForSessionMode("auto"), "full-access");
  assert.strictEqual(kimiRuntimeModeForSessionMode("yolo"), "auto-accept-edits");
  assert.strictEqual(kimiRuntimeModeForSessionMode("default"), "approval-required");
  assert.strictEqual(kimiRuntimeModeForSessionMode("plan"), "approval-required");
  assert.isUndefined(kimiRuntimeModeForSessionMode("unknown"));
});

// Records trimmed from Kimi Code 2.5.3's wire.jsonl after the follow-up model request failed.
const failedTurn = (turnId: number) =>
  JSON.stringify({
    type: "turn.ended",
    agentId: "main",
    turnId,
    reason: "failed",
    error: {
      code: "provider.overloaded",
      message: "upstream overloaded",
      name: "APIProviderOverloadedError",
      details: { statusCode: 500 },
      retryable: true,
    },
    durationMs: 138873,
    time: 1794813146537,
  }) + "\n";
const completedTurn = (turnId: number) =>
  JSON.stringify({
    type: "turn.ended",
    agentId: "main",
    turnId,
    reason: "completed",
  }) + "\n";

it.layer(NodeServices.layer)("makeKimiPromptOutcomeWatch", (it) => {
  it.effect("fails only the turn this prompt ended, once Kimi writes its outcome", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fileSystem.makeTempDirectoryScoped();
      const agentDirectory = path.join(home, "sessions", "wd_proj_1", SESSION_ID, "agents", "main");
      yield* fileSystem.makeDirectory(agentDirectory, { recursive: true });
      const wire = path.join(agentDirectory, "wire.jsonl");
      // An earlier turn's failure is history, not this prompt's outcome.
      yield* fileSystem.writeFileString(wire, failedTurn(0));
      const append = (text: string) => fileSystem.writeFileString(wire, text, { flag: "a" });
      // Signals once a poll has closed the log, so the check is already waiting for its next poll.
      const polls = yield* Queue.unbounded<void>();
      const watch = yield* makeKimiPromptOutcomeWatch(home).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fileSystem,
          open: (path, options) =>
            Effect.addFinalizer(() => Queue.offer(polls, undefined)).pipe(
              Effect.andThen(fileSystem.open(path, options)),
            ),
        }),
      );

      const completed = yield* watch(SESSION_ID);
      yield* append(completedTurn(1));
      assert.isUndefined(yield* completed(endTurn));
      yield* Queue.take(polls);

      // Kimi answers the prompt before `turn.ended` reaches disk.
      const failed = yield* watch(SESSION_ID);
      yield* append(failedTurn(2).slice(0, 40));
      const pending = yield* failed(endTurn).pipe(Effect.forkChild);
      yield* Queue.take(polls);
      yield* append(failedTurn(2).slice(40));
      yield* TestClock.adjust("50 millis");
      assert.deepStrictEqual(yield* Fiber.join(pending), {
        class: "provider_error",
        message: "upstream overloaded",
        code: "provider.overloaded",
        retryable: true,
      });
    }),
  );
});

const taskStarted = (taskId: string) =>
  JSON.stringify({
    type: "task.started",
    agentId: "main",
    info: { taskId, status: "running" },
  }) + "\n";

const taskTerminated = (taskId: string, status = "completed") =>
  JSON.stringify({
    type: "task.terminated",
    agentId: "main",
    info: { taskId, status },
  }) + "\n";

const wakePrompt = (turnId: number, promptOnly = false) =>
  JSON.stringify({
    type: "turn.prompt",
    agentId: "main",
    turnId,
    ...(promptOnly ? { promptOnly: true } : {}),
    origin: { kind: "task", taskId: "bash-1", status: "completed" },
    trigger: "notify",
  }) + "\n";

const endedTurnWithContinuation = (
  turnId: number,
  continuation: "none" | "background" | "turn",
  stopReason?: string,
) =>
  JSON.stringify({
    type: "turn.ended",
    agentId: "main",
    turnId,
    reason: "completed",
    ...(stopReason === undefined ? {} : { stopReason }),
    continuation,
  }) + "\n";

it.layer(NodeServices.layer)("makeKimiSessionMonitor", (it) => {
  it.effect("tracks live background tasks and wake turns while ignoring pre-session history", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fileSystem.makeTempDirectoryScoped();
      const agentDirectory = path.join(home, "sessions", "wd_proj_1", SESSION_ID, "agents", "main");
      yield* fileSystem.makeDirectory(agentDirectory, { recursive: true });
      const wire = path.join(agentDirectory, "wire.jsonl");
      const append = (text: string) => fileSystem.writeFileString(wire, text, { flag: "a" });

      // Pre-existing unclosed task from an earlier process must not pin a fresh runtime.
      yield* fileSystem.writeFileString(wire, taskStarted("bash-stale"));
      const monitor = yield* makeKimiSessionMonitor(home);
      assert.isFalse(yield* monitor.hasPendingBackgroundWork(SESSION_ID));
      assert.isFalse(yield* monitor.hasPendingReply(SESSION_ID));

      // Turn 1 starts a background task and settles with continuation="background".
      const checkTurn1 = yield* monitor.watchPromptOutcome(SESSION_ID);
      yield* append(taskStarted("bash-live"));
      yield* append(endedTurnWithContinuation(1, "background"));
      assert.isUndefined(yield* checkTurn1(endTurn));
      assert.isTrue(yield* monitor.hasPendingBackgroundWork(SESSION_ID));
      assert.isFalse(yield* monitor.hasPendingReply(SESSION_ID));

      // Task finishes and queues a wake turn; both background work and reply stay pending.
      yield* append(taskTerminated("bash-live", "completed"));
      assert.isTrue(yield* monitor.hasPendingBackgroundWork(SESSION_ID));
      assert.isTrue(yield* monitor.hasPendingReply(SESSION_ID));

      yield* append(wakePrompt(2));
      assert.isTrue(yield* monitor.hasPendingBackgroundWork(SESSION_ID));
      assert.isTrue(yield* monitor.hasPendingReply(SESSION_ID));

      // Wake turn ends with continuation="turn" (a second wake follows immediately).
      yield* append(endedTurnWithContinuation(2, "turn"));
      assert.isTrue(yield* monitor.hasPendingBackgroundWork(SESSION_ID));
      assert.isTrue(yield* monitor.hasPendingReply(SESSION_ID));

      // Second wake settles cleanly with continuation="none".
      yield* append(wakePrompt(3));
      yield* append(endedTurnWithContinuation(3, "none"));
      assert.isFalse(yield* monitor.hasPendingBackgroundWork(SESSION_ID));
      assert.isFalse(yield* monitor.hasPendingReply(SESSION_ID));

      // Killed tasks clear active tasks without expecting a wake reply.
      const checkTurn4 = yield* monitor.watchPromptOutcome(SESSION_ID);
      yield* append(taskStarted("bash-killed"));
      yield* append(endedTurnWithContinuation(4, "background"));
      assert.isUndefined(yield* checkTurn4(endTurn));
      yield* append(taskTerminated("bash-killed", "killed"));
      assert.isFalse(yield* monitor.hasPendingBackgroundWork(SESSION_ID));
      assert.isFalse(yield* monitor.hasPendingReply(SESSION_ID));

      // Disposing the session clears tracked state on process exit.
      yield* append(taskStarted("bash-before-exit"));
      assert.isTrue(yield* monitor.hasPendingBackgroundWork(SESSION_ID));
      monitor.disposeSession(SESSION_ID);
      assert.isFalse(yield* monitor.hasPendingBackgroundWork(SESSION_ID));
    }),
  );
});
