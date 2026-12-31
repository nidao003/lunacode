import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  NodeId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2Checkpoint,
  type OrchestrationV2CheckpointScope,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as CheckpointDiffQuery from "../checkpointing/CheckpointDiffQuery.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import { checkpointRefForScopeOrdinal } from "../orchestration-v2/CheckpointService.ts";
import type * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as CheckpointCaptureIndex from "../vcs/checkpointCaptureIndex.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as LunaCheckpointCleanupStore from "./checkpointCleanupStore.ts";
import {
  computeProtectedForkAncestors,
  isThreadExpiredBySettled,
  planScopeRefDeletions,
  pruneRetainedCheckpointRefs,
} from "./checkpointRefRetention.ts";

const NOW_MS = Date.parse("2026-12-30T12:00:00.000Z");
const DAY_MS = 86_400_000;
const isoAt = (offsetMs: number) => DateTime.formatIso(DateTime.makeUnsafe(NOW_MS + offsetMs));

const legacyRef = (threadId: string, turn: number) =>
  `refs/t3/checkpoints/${Base64Url.encode(threadId)}/turn/${turn}`;

const testLayer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "luna-cp-retention-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const integrationLayer = Layer.mergeAll(
  testLayer,
  LunaCheckpointCleanupStore.layer.pipe(Layer.provide(testLayer)),
  Sqlite.layerMemory,
);

const stubThreadCommands = {
  withLock: <A, E, R>(_threadId: ThreadId, effect: Effect.Effect<A, E, R>) => effect,
} as unknown as ThreadCommandExecutor.ThreadCommandExecutor["Service"];

const runRetentionTest = Effect.fn("test.setupRetentionFixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const store = yield* LunaCheckpointCleanupStore.LunaCheckpointCleanupConfigService;
  const repo = yield* fs.makeTempDirectoryScoped({ prefix: "luna-cp-repo-" });

  const command = (cwd: string, args: ReadonlyArray<string>) =>
    git.execute({
      operation: "test.git",
      cwd,
      args,
    });

  yield* command(repo, ["init", "-b", "main"]);
  yield* command(repo, ["config", "user.name", "Test User"]);
  yield* command(repo, ["config", "user.email", "test@example.com"]);
  yield* fs.writeFileString(path.join(repo, "file.txt"), "v0\n");
  yield* command(repo, ["add", "."]);
  yield* command(repo, ["commit", "-m", "init"]);

  const timestamp = isoAt(0);
  yield* sql`INSERT INTO projection_projects ${sql.insert({
    project_id: "project-1",
    title: "Retention test",
    workspace_root: repo,
    scripts_json: "[]",
    created_at: timestamp,
    updated_at: timestamp,
    deleted_at: null,
  })}`;

  const addThread = Effect.fn("test.addThread")(function* (
    id: string,
    options: {
      readonly archivedAt?: string | null;
      readonly settledAt?: string | null;
      readonly settledOverride?: "settled" | "active" | null;
      readonly activeRunId?: string | null;
      readonly status?: string;
      readonly latestUserMessageAt?: string | null;
      readonly source?: string | null;
      readonly deletedAt?: string | null;
    } = {},
  ) {
    const scopeId = CheckpointScopeId.make(`scope:${id}`);
    yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
      thread_id: id,
      project_id: "project-1",
      title: id,
      default_provider: "codex",
      runtime_mode: "full-access",
      interaction_mode: "default",
      created_at: isoAt(-30 * DAY_MS),
      updated_at: isoAt(-20 * DAY_MS),
      archived_at: options.archivedAt ?? null,
      deleted_at: options.deletedAt ?? null,
      payload_json: JSON.stringify({
        worktreePath: repo,
        settledAt: options.settledAt ?? null,
        settledOverride: options.settledOverride ?? null,
        activeRunId: options.activeRunId ?? null,
        status: options.status ?? "completed",
        latestUserMessageAt: options.latestUserMessageAt ?? null,
        forkedFrom: options.source ? { type: "run", threadId: options.source } : null,
      }),
    })}`;
    yield* sql`INSERT INTO orchestration_v2_projection_checkpoint_scopes ${sql.insert({
      scope_id: scopeId,
      thread_id: id,
      node_id: `node:${id}`,
      kind: "root_run",
      ordinal_within_parent: 0,
      advances_app_run_count: 1,
      created_at: isoAt(-30 * DAY_MS),
      payload_json: JSON.stringify({ cwd: repo }),
    })}`;
    const ordinalPrefix = (yield* checkpointRefForScopeOrdinal({
      scopeId,
      ordinalWithinScope: 0,
    })).slice(0, -1);
    const scopeRootPrefix = ordinalPrefix.slice(0, -"ordinal/".length);
    return { scopeId, ordinalPrefix, scopeRootPrefix };
  });

  const addCheckpointRow = (input: {
    readonly threadId: string;
    readonly scopeId: CheckpointScopeId;
    readonly ordinal: number;
    readonly ref: string;
    readonly status?: string;
    readonly files?: ReadonlyArray<{
      readonly path: string;
      readonly kind: string;
      readonly additions: number;
      readonly deletions: number;
    }>;
  }) =>
    sql`INSERT INTO orchestration_v2_projection_checkpoints ${sql.insert({
      checkpoint_id: `checkpoint:${input.scopeId}:${input.ordinal}`,
      thread_id: input.threadId,
      scope_id: input.scopeId,
      run_id: input.ordinal === 0 ? null : `run:${input.threadId}:${input.ordinal}`,
      node_id: `node:${input.threadId}`,
      ordinal_within_scope: input.ordinal,
      app_run_ordinal: input.ordinal === 0 ? null : input.ordinal,
      status: input.status ?? "ready",
      captured_at: isoAt(-20 * DAY_MS),
      payload_json: JSON.stringify({
        id: `checkpoint:${input.scopeId}:${input.ordinal}`,
        ref: input.ref,
        status: input.status ?? "ready",
        files: input.files ?? [{ path: "file.txt", kind: "modified", additions: 1, deletions: 0 }],
      }),
    })}`;

  const listRefs = () =>
    command(repo, ["for-each-ref", "--format=%(refname)", "refs/t3/"]).pipe(
      Effect.map((result) => result.stdout.trim().split("\n").filter(Boolean).sort()),
    );

  const runPrune = () =>
    pruneRetainedCheckpointRefs({
      service: store,
      nowMs: NOW_MS,
      sql,
      git,
      fs,
      path,
      threadCommands: stubThreadCommands,
    });

  return {
    fs,
    path,
    sql,
    git,
    store,
    repo,
    command,
    addThread,
    addCheckpointRow,
    listRefs,
    runPrune,
  };
});

describe("checkpointRefRetention pure helpers", () => {
  it("evaluates settled/archived expiration safely", () => {
    const base = {
      archivedAt: null,
      settledAt: null,
      settledOverride: null,
      activeRunId: null,
      status: "completed",
      latestUserMessageAt: null,
      latestRunRequestedAt: null,
      latestRunStartedAt: null,
      latestRunCompletedAt: null,
    };

    expect(isThreadExpiredBySettled({ ...base, archivedAt: isoAt(-15 * DAY_MS) }, NOW_MS, 14)).toBe(
      true,
    );
    expect(isThreadExpiredBySettled({ ...base, archivedAt: isoAt(-10 * DAY_MS) }, NOW_MS, 14)).toBe(
      false,
    );
    expect(isThreadExpiredBySettled({ ...base, settledAt: isoAt(-20 * DAY_MS) }, NOW_MS, 14)).toBe(
      true,
    );
    expect(
      isThreadExpiredBySettled(
        { ...base, settledAt: isoAt(-20 * DAY_MS), settledOverride: "active" },
        NOW_MS,
        14,
      ),
    ).toBe(false);
    expect(
      isThreadExpiredBySettled(
        { ...base, settledAt: isoAt(-20 * DAY_MS), latestUserMessageAt: isoAt(-2 * DAY_MS) },
        NOW_MS,
        14,
      ),
    ).toBe(false);
    expect(
      isThreadExpiredBySettled({ ...base, archivedAt: isoAt(-100 * DAY_MS) }, NOW_MS, null),
    ).toBe(false);
  });

  it("plans full expiry vs per-scope cap deletions accurately", () => {
    const root = "refs/t3/orchestration-v2/checkpoints/abc/";
    const refs = [
      `${root}ordinal/0`,
      `${root}ordinal/1`,
      `${root}ordinal/2`,
      `${root}ordinal/3`,
      `${root}ordinal/4`,
      `${root}ordinal/1-start`,
      `${root}ordinal/2-refused-start`,
      `${root}ordinal/3-start`,
      `${root}pre-rewind`,
    ];

    const expired = planScopeRefDeletions({
      refs,
      scopeRootPrefix: root,
      expiredBySettled: true,
      maxRefsPerScope: 2,
    });
    expect(expired.markAllScopeRowsMissing).toBe(true);
    expect(expired.removeCaptureIndex).toBe(true);
    expect(expired.deletions.map((d) => d.ref)).toEqual(refs);
    expect(expired.deletions.every((d) => d.reason === "settled-expiry")).toBe(true);

    const capped = planScopeRefDeletions({
      refs,
      scopeRootPrefix: root,
      expiredBySettled: false,
      maxRefsPerScope: 3,
    });
    expect(capped.markAllScopeRowsMissing).toBe(false);
    expect(capped.removeCaptureIndex).toBe(false);
    expect(capped.evictedOrdinals).toEqual([0, 1]);
    expect(capped.deletions.map((d) => d.ref).sort()).toEqual([
      `${root}ordinal/0`,
      `${root}ordinal/1`,
      `${root}ordinal/1-start`,
    ]);

    const underCap = planScopeRefDeletions({
      refs,
      scopeRootPrefix: root,
      expiredBySettled: false,
      maxRefsPerScope: 5,
    });
    expect(underCap.deletions).toEqual([]);
  });

  it("computes transitive run-fork ancestors with cycle safety", () => {
    const parents = new Map<ThreadId, ThreadId>([
      [ThreadId.make("child"), ThreadId.make("mid")],
      [ThreadId.make("mid"), ThreadId.make("root")],
      [ThreadId.make("loopA"), ThreadId.make("loopB")],
      [ThreadId.make("loopB"), ThreadId.make("loopA")],
    ]);
    const protectedSet = computeProtectedForkAncestors(
      new Set([ThreadId.make("child"), ThreadId.make("loopA")]),
      parents,
    );
    expect([...protectedSet].sort()).toEqual(["loopB", "mid", "root"]);
  });
});

describe("pruneRetainedCheckpointRefs integration", () => {
  it.live(
    "prunes expired archived/settled threads while preserving rows, user reflog, and unknown refs",
    () =>
      Effect.gen(function* () {
        const { fs, path, sql, repo, command, addThread, addCheckpointRow, listRefs, runPrune } =
          yield* runRetentionTest();
        const expired = yield* addThread("expired", { archivedAt: isoAt(-20 * DAY_MS) });
        const recent = yield* addThread("recent", { settledAt: isoAt(-5 * DAY_MS) });
        const expiredRefs = [
          yield* checkpointRefForScopeOrdinal({ scopeId: expired.scopeId, ordinalWithinScope: 0 }),
          yield* checkpointRefForScopeOrdinal({ scopeId: expired.scopeId, ordinalWithinScope: 1 }),
          `${expired.ordinalPrefix}1-start`,
          `${expired.scopeRootPrefix}pre-rewind`,
          legacyRef("expired", 0),
        ];
        const recentRefs = [
          yield* checkpointRefForScopeOrdinal({ scopeId: recent.scopeId, ordinalWithinScope: 0 }),
          legacyRef("recent", 0),
        ];
        const unknownOwnerRef = legacyRef("other-home", 0);

        for (const ref of [...expiredRefs, ...recentRefs, unknownOwnerRef]) {
          yield* command(repo, ["update-ref", ref, "HEAD"]);
        }
        yield* addCheckpointRow({
          threadId: "expired",
          scopeId: expired.scopeId,
          ordinal: 0,
          ref: expiredRefs[0]!,
          files: [{ path: "kept.ts", kind: "modified", additions: 3, deletions: 1 }],
        });
        yield* addCheckpointRow({
          threadId: "expired",
          scopeId: expired.scopeId,
          ordinal: 1,
          ref: expiredRefs[1]!,
        });

        const indexRoot = CheckpointCaptureIndex.storeRoot(path, path.join(repo, ".git"));
        const expiredIndexDir = path.join(
          indexRoot,
          `${CheckpointCaptureIndex.scopeDirectoryPrefix(expired.ordinalPrefix)}cwd`,
        );
        const recentIndexDir = path.join(
          indexRoot,
          `${CheckpointCaptureIndex.scopeDirectoryPrefix(recent.ordinalPrefix)}cwd`,
        );
        yield* fs.makeDirectory(expiredIndexDir, { recursive: true });
        yield* fs.makeDirectory(recentIndexDir, { recursive: true });

        const reflogBefore = (yield* command(repo, ["reflog", "show", "HEAD"])).stdout;
        const summary = yield* runPrune();

        expect(summary.removedRefs).toBe(expiredRefs.length);
        expect(summary.removedBySettledExpiry).toBe(expiredRefs.length);
        expect(summary.removedByScopeLimit).toBe(0);
        expect(summary.updatedCheckpoints).toBe(2);
        expect(yield* listRefs()).toEqual([...recentRefs, unknownOwnerRef].sort());
        expect(yield* fs.exists(expiredIndexDir)).toBe(false);
        expect(yield* fs.exists(recentIndexDir)).toBe(true);
        expect((yield* command(repo, ["reflog", "show", "HEAD"])).stdout).toBe(reflogBefore);

        const rows = yield* sql<{
          readonly status: string;
          readonly payloadStatus: string;
          readonly files: string;
        }>`
          SELECT status,
            json_extract(payload_json, '$.status') AS "payloadStatus",
            json_extract(payload_json, '$.files') AS files
          FROM orchestration_v2_projection_checkpoints
          WHERE thread_id = 'expired'
          ORDER BY ordinal_within_scope
        `;
        expect(rows).toHaveLength(2);
        expect(rows[0]!.status).toBe("missing");
        expect(rows[0]!.payloadStatus).toBe("missing");
        expect(JSON.parse(rows[0]!.files)).toEqual([
          { path: "kept.ts", kind: "modified", additions: 3, deletions: 1 },
        ]);
        expect(rows[1]!.status).toBe("missing");
        expect(rows[1]!.payloadStatus).toBe("missing");
      }).pipe(Effect.provide(integrationLayer)),
  );

  it.live("protects expired fork ancestors until the active fork child also expires", () =>
    Effect.gen(function* () {
      const { sql, repo, command, addThread, listRefs, runPrune } = yield* runRetentionTest();
      const source = yield* addThread("source", { archivedAt: isoAt(-30 * DAY_MS) });
      const child = yield* addThread("child", { source: "source" });
      const sourceRef = yield* checkpointRefForScopeOrdinal({
        scopeId: source.scopeId,
        ordinalWithinScope: 0,
      });
      const childRef = yield* checkpointRefForScopeOrdinal({
        scopeId: child.scopeId,
        ordinalWithinScope: 0,
      });
      yield* command(repo, ["update-ref", sourceRef, "HEAD"]);
      yield* command(repo, ["update-ref", childRef, "HEAD"]);

      yield* runPrune();
      expect(yield* listRefs()).toEqual([childRef, sourceRef].sort());

      yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at = ${isoAt(-20 * DAY_MS)} WHERE thread_id = 'child'`;
      yield* runPrune();
      expect(yield* listRefs()).toEqual([]);
    }).pipe(Effect.provide(integrationLayer)),
  );

  it.live("caps active thread refs to latest N, cleans orphaned -start, and keeps pre-rewind", () =>
    Effect.gen(function* () {
      const { sql, repo, command, addThread, addCheckpointRow, listRefs, runPrune } =
        yield* runRetentionTest();
      const active = yield* addThread("active");
      const allOrdinals: string[] = [];
      for (let ordinal = 0; ordinal <= 24; ordinal += 1) {
        const ref = yield* checkpointRefForScopeOrdinal({
          scopeId: active.scopeId,
          ordinalWithinScope: ordinal,
        });
        allOrdinals.push(ref);
        yield* command(repo, ["update-ref", ref, "HEAD"]);
        yield* addCheckpointRow({ threadId: "active", scopeId: active.scopeId, ordinal, ref });
      }
      const oldStart = `${active.ordinalPrefix}3-start`;
      const keptStart = `${active.ordinalPrefix}22-start`;
      const preRewind = `${active.scopeRootPrefix}pre-rewind`;
      for (const ref of [oldStart, keptStart, preRewind]) {
        yield* command(repo, ["update-ref", ref, "HEAD"]);
      }

      const summary = yield* runPrune();
      expect(summary.removedBySettledExpiry).toBe(0);
      expect(summary.removedByScopeLimit).toBe(6);
      expect(summary.updatedCheckpoints).toBe(5);
      expect(yield* listRefs()).toEqual([...allOrdinals.slice(5), keptStart, preRewind].sort());

      const statuses = yield* sql<{ readonly ordinal: number; readonly status: string }>`
        SELECT ordinal_within_scope AS ordinal, status
        FROM orchestration_v2_projection_checkpoints
        WHERE thread_id = 'active'
        ORDER BY ordinal_within_scope
      `;
      expect(statuses.slice(0, 5).every((row) => row.status === "missing")).toBe(true);
      expect(statuses.slice(5).every((row) => row.status === "ready")).toBe(true);
    }).pipe(Effect.provide(integrationLayer)),
  );

  it.live("skips active running threads, pending outbox threads, and disabled config", () =>
    Effect.gen(function* () {
      const { sql, store, repo, command, addThread, listRefs, runPrune } =
        yield* runRetentionTest();
      const running = yield* addThread("running", {
        archivedAt: isoAt(-30 * DAY_MS),
        activeRunId: "run-live",
        status: "running",
      });
      const outbox = yield* addThread("outbox", { archivedAt: isoAt(-30 * DAY_MS) });
      yield* sql`INSERT INTO orchestration_v2_effect_outbox ${sql.insert({
        effect_id: "effect-1",
        thread_id: "outbox",
        command_id: "cmd-1",
        effect_type: "checkpoint.capture",
        payload_json: "{}",
        status: "pending",
        attempt_count: 0,
        available_at: isoAt(0),
        created_at: isoAt(0),
        updated_at: isoAt(0),
      })}`;
      const runningRef = yield* checkpointRefForScopeOrdinal({
        scopeId: running.scopeId,
        ordinalWithinScope: 0,
      });
      const outboxRef = yield* checkpointRefForScopeOrdinal({
        scopeId: outbox.scopeId,
        ordinalWithinScope: 0,
      });
      yield* command(repo, ["update-ref", runningRef, "HEAD"]);
      yield* command(repo, ["update-ref", outboxRef, "HEAD"]);

      yield* runPrune();
      expect(yield* listRefs()).toEqual([outboxRef, runningRef].sort());

      const expired = yield* addThread("expired-disabled", { archivedAt: isoAt(-30 * DAY_MS) });
      const disabledRef = yield* checkpointRefForScopeOrdinal({
        scopeId: expired.scopeId,
        ordinalWithinScope: 0,
      });
      yield* command(repo, ["update-ref", disabledRef, "HEAD"]);
      yield* store.update({ settledAfterDays: null, maxRefsPerScope: null });
      const disabledSummary = yield* runPrune();
      expect(disabledSummary.removedRefs).toBe(0);
      expect(disabledSummary.scannedRepositories).toBe(0);
      expect(yield* listRefs()).toEqual([disabledRef, outboxRef, runningRef].sort());
    }).pipe(Effect.provide(integrationLayer)),
  );

  it.live("deletes mirrored checkpoint refs in initialized submodules", () =>
    Effect.gen(function* () {
      const { fs, path, repo, command, addThread, listRefs, runPrune } = yield* runRetentionTest();
      const source = yield* fs.makeTempDirectoryScoped({ prefix: "luna-cp-sub-" });
      yield* command(source, ["clone", "--no-hardlinks", repo, "."]);
      const fileProtocol = ["-c", "protocol.file.allow=always"];
      yield* command(repo, [...fileProtocol, "submodule", "add", source, "nested"]);
      yield* command(repo, ["commit", "-m", "add submodule"]);

      const nested = path.join(repo, "nested");
      const expired = yield* addThread("expired-sub", { archivedAt: isoAt(-20 * DAY_MS) });
      const ref = yield* checkpointRefForScopeOrdinal({
        scopeId: expired.scopeId,
        ordinalWithinScope: 0,
      });
      yield* command(repo, ["update-ref", ref, "HEAD"]);
      yield* command(nested, ["update-ref", ref, "HEAD"]);

      yield* runPrune();
      expect(yield* listRefs()).toEqual([]);
      expect((yield* command(nested, ["for-each-ref", "refs/t3/"])).stdout.trim()).toBe("");
    }).pipe(Effect.provide(integrationLayer)),
  );

  it.live("getFullThreadDiff degrades gracefully after ordinal/0 is pruned to missing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const git = yield* GitVcsDriver.GitVcsDriver;
      const repo = yield* fs.makeTempDirectoryScoped({ prefix: "luna-cp-diff-" });
      const command = (args: ReadonlyArray<string>) =>
        git.execute({ operation: "test.diff", cwd: repo, args });

      yield* command(["init", "-b", "main"]);
      yield* command(["config", "user.name", "Test User"]);
      yield* command(["config", "user.email", "test@example.com"]);
      yield* fs.writeFileString(path.join(repo, "a.txt"), "base\n");
      yield* command(["add", "."]);
      yield* command(["commit", "-m", "base"]);

      const scopeId = CheckpointScopeId.make("scope:diff");
      const threadId = ThreadId.make("thread:diff");
      const nodeId = NodeId.make("node:diff");
      const ref0 = yield* checkpointRefForScopeOrdinal({ scopeId, ordinalWithinScope: 0 });
      const ref1 = yield* checkpointRefForScopeOrdinal({ scopeId, ordinalWithinScope: 1 });
      const ref2 = yield* checkpointRefForScopeOrdinal({ scopeId, ordinalWithinScope: 2 });

      yield* command(["update-ref", ref1, "HEAD"]);
      yield* fs.writeFileString(path.join(repo, "a.txt"), "base\nchanged\n");
      yield* command(["add", "."]);
      yield* command(["commit", "-m", "change"]);
      yield* command(["update-ref", ref2, "HEAD"]);

      const now = DateTime.makeUnsafe(NOW_MS);
      const run1 = { id: RunId.make("run:1"), status: "completed" as const } as OrchestrationV2Run;
      const run2 = { id: RunId.make("run:2"), status: "completed" as const } as OrchestrationV2Run;
      const scope = {
        id: scopeId,
        kind: "root_run" as const,
        cwd: repo,
      } as OrchestrationV2CheckpointScope;
      const cp0: OrchestrationV2Checkpoint = {
        id: CheckpointId.make("cp:0"),
        threadId,
        scopeId,
        runId: null,
        nodeId,
        parentCheckpointId: null,
        ordinalWithinScope: 0,
        appRunOrdinal: null,
        ref: CheckpointRef.make(ref0),
        status: "missing",
        files: [],
        capturedAt: now,
      };
      const cp1: OrchestrationV2Checkpoint = {
        ...cp0,
        id: CheckpointId.make("cp:1"),
        runId: run1.id,
        ordinalWithinScope: 1,
        appRunOrdinal: 1,
        ref: CheckpointRef.make(ref1),
        status: "ready",
      };
      const cp2: OrchestrationV2Checkpoint = {
        ...cp1,
        id: CheckpointId.make("cp:2"),
        runId: run2.id,
        ordinalWithinScope: 2,
        appRunOrdinal: 2,
        ref: CheckpointRef.make(ref2),
      };

      const diffQueryLayer = CheckpointDiffQuery.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(CheckpointStore.CheckpointStore, {
              hasCheckpointRef: (input: {
                readonly cwd: string;
                readonly checkpointRef: CheckpointRef;
              }) =>
                git
                  .execute({
                    operation: "test.hasRef",
                    cwd: input.cwd,
                    args: ["rev-parse", "--verify", "--quiet", `${input.checkpointRef}^{commit}`],
                    allowNonZeroExit: true,
                  })
                  .pipe(Effect.map((r) => r.exitCode === 0)),
              listAuthoredPaths: () => Effect.succeed(null),
              diffCheckpoints: (input: {
                readonly cwd: string;
                readonly fromCheckpointRef: CheckpointRef;
                readonly toCheckpointRef: CheckpointRef;
              }) =>
                git
                  .execute({
                    operation: "test.diffCheckpoints",
                    cwd: input.cwd,
                    args: [
                      "diff",
                      "--patch",
                      `${input.fromCheckpointRef}^{commit}`,
                      `${input.toCheckpointRef}^{commit}`,
                    ],
                  })
                  .pipe(Effect.map((r) => r.stdout)),
            } as unknown as CheckpointStore.CheckpointStore["Service"]),
            Layer.succeed(ThreadManagement.ThreadManagementService, {
              getCheckpointContext: () =>
                Effect.succeed({
                  runs: [run1, run2],
                  checkpointScopes: [scope],
                  checkpoints: [cp0, cp1, cp2],
                }),
            } as unknown as ThreadManagement.ThreadManagementService["Service"]),
          ),
        ),
      );

      const result = yield* Effect.gen(function* () {
        const query = yield* CheckpointDiffQuery.CheckpointDiffQuery;
        return yield* query.getFullThreadDiff({ threadId, toTurnCount: 2 });
      }).pipe(Effect.provide(diffQueryLayer));

      expect(result.diff).toContain("+changed");
    }).pipe(Effect.provide(testLayer)),
  );
});
