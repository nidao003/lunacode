import { CheckpointScopeId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG,
  type LunaCheckpointCleanupLastRun,
} from "@t3tools/contracts/lunaCheckpointCleanup";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { isWslSharePath } from "@t3tools/shared/path";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as SqlClient from "effect/sql/SqlClient";

import { checkpointRefForScopeOrdinal } from "../orchestration-v2/CheckpointService.ts";
import type * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as CheckpointCaptureIndex from "../vcs/checkpointCaptureIndex.ts";
import type * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import type { LunaCheckpointCleanupConfigServiceShape } from "./checkpointCleanupStore.ts";

const DAY_MS = 86_400_000;
const DELETE_REF_BATCH_SIZE = 4_096;
const CHECKPOINT_ROW_BATCH_SIZE = 50;
const ORDINAL_SUFFIX = /^ordinal\/(0|[1-9]\d*)$/;
const START_SUFFIX = /^ordinal\/([1-9]\d*)-(?:refused-)?start$/;
const LEGACY_TURN_SUFFIX = /^(0|[1-9]\d*)$/;

export interface CheckpointThreadActivityRow {
  readonly archivedAt: string | null;
  readonly settledAt: string | null;
  readonly settledOverride: string | null;
  readonly activeRunId: string | null;
  readonly status: string | null;
  readonly latestUserMessageAt: string | null;
  readonly latestRunRequestedAt: string | null;
  readonly latestRunStartedAt: string | null;
  readonly latestRunCompletedAt: string | null;
}

export type ParsedScopeRefSuffix =
  | { readonly kind: "pre-rewind" }
  | { readonly kind: "ordinal"; readonly ordinal: number }
  | { readonly kind: "start"; readonly ordinal: number };

export type ScopeRefDeletionReason = "settled-expiry" | "scope-limit";

export interface PlannedRefDeletion {
  readonly ref: string;
  readonly reason: ScopeRefDeletionReason;
}

export interface ScopeRefDeletionPlan {
  readonly deletions: ReadonlyArray<PlannedRefDeletion>;
  readonly markAllScopeRowsMissing: boolean;
  readonly evictedOrdinals: ReadonlyArray<number>;
  readonly removeCaptureIndex: boolean;
}

export interface LegacyRefDeletionPlan {
  readonly deletions: ReadonlyArray<PlannedRefDeletion>;
}

function parseTimestampMs(value: string | null | undefined): number | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isThreadIdleForCheckpointCleanup(
  row: Pick<CheckpointThreadActivityRow, "activeRunId" | "status">,
): boolean {
  return row.activeRunId === null && row.status !== "running";
}

export function isThreadExpiredBySettled(
  row: CheckpointThreadActivityRow,
  nowMs: number,
  settledAfterDays: number | null,
): boolean {
  if (settledAfterDays === null) return false;
  const archivedMs = parseTimestampMs(row.archivedAt);
  const settledMs = row.settledOverride === "active" ? null : parseTimestampMs(row.settledAt);
  const closedCandidates = [archivedMs, settledMs].filter(
    (value): value is number => value !== null,
  );
  if (closedCandidates.length === 0) return false;
  const closedAtMs = Math.max(...closedCandidates);
  const activityCandidates = [
    row.latestUserMessageAt,
    row.latestRunRequestedAt,
    row.latestRunStartedAt,
    row.latestRunCompletedAt,
  ]
    .map(parseTimestampMs)
    .filter((value): value is number => value !== null);
  const activityMs = activityCandidates.length === 0 ? 0 : Math.max(...activityCandidates);
  const effectiveIdleSinceMs = Math.max(closedAtMs, activityMs);
  return nowMs - effectiveIdleSinceMs >= settledAfterDays * DAY_MS;
}

export function computeProtectedForkAncestors(
  liveNonExpiredThreadIds: ReadonlySet<ThreadId>,
  forkParentByThreadId: ReadonlyMap<ThreadId, ThreadId>,
): ReadonlySet<ThreadId> {
  const protectedAncestors = new Set<ThreadId>();
  for (const threadId of liveNonExpiredThreadIds) {
    const visited = new Set<ThreadId>([threadId]);
    let parent = forkParentByThreadId.get(threadId);
    while (parent !== undefined && !visited.has(parent)) {
      visited.add(parent);
      protectedAncestors.add(parent);
      parent = forkParentByThreadId.get(parent);
    }
  }
  return protectedAncestors;
}

function parseScopeRefSuffix(suffix: string): ParsedScopeRefSuffix | null {
  if (suffix === "pre-rewind") {
    return { kind: "pre-rewind" };
  }
  const ordinalMatch = ORDINAL_SUFFIX.exec(suffix);
  if (ordinalMatch !== null) {
    return { kind: "ordinal", ordinal: Number(ordinalMatch[1]) };
  }
  const startMatch = START_SUFFIX.exec(suffix);
  if (startMatch !== null) {
    return { kind: "start", ordinal: Number(startMatch[1]) };
  }
  return null;
}

export function planScopeRefDeletions(input: {
  readonly refs: ReadonlyArray<string>;
  readonly scopeRootPrefix: string;
  readonly expiredBySettled: boolean;
  readonly maxRefsPerScope: number | null;
}): ScopeRefDeletionPlan {
  const parsed: Array<{ readonly ref: string; readonly suffix: ParsedScopeRefSuffix }> = [];
  for (const ref of input.refs) {
    if (!ref.startsWith(input.scopeRootPrefix)) continue;
    const suffix = parseScopeRefSuffix(ref.slice(input.scopeRootPrefix.length));
    if (suffix !== null) {
      parsed.push({ ref, suffix });
    }
  }
  if (parsed.length === 0) {
    return {
      deletions: [],
      markAllScopeRowsMissing: input.expiredBySettled,
      evictedOrdinals: [],
      removeCaptureIndex: input.expiredBySettled,
    };
  }
  if (input.expiredBySettled) {
    return {
      deletions: parsed.map((entry) => ({ ref: entry.ref, reason: "settled-expiry" as const })),
      markAllScopeRowsMissing: true,
      evictedOrdinals: [],
      removeCaptureIndex: true,
    };
  }
  if (input.maxRefsPerScope === null) {
    return {
      deletions: [],
      markAllScopeRowsMissing: false,
      evictedOrdinals: [],
      removeCaptureIndex: false,
    };
  }
  const uniqueOrdinals = new Set<number>();
  for (const entry of parsed) {
    if (entry.suffix.kind === "ordinal") {
      uniqueOrdinals.add(entry.suffix.ordinal);
    }
  }
  const sortedOrdinals = [...uniqueOrdinals].sort((a, b) => a - b);
  if (sortedOrdinals.length <= input.maxRefsPerScope) {
    return {
      deletions: [],
      markAllScopeRowsMissing: false,
      evictedOrdinals: [],
      removeCaptureIndex: false,
    };
  }
  const cutIndex = sortedOrdinals.length - input.maxRefsPerScope;
  const evictedOrdinals = sortedOrdinals.slice(0, cutIndex);
  const evictedSet = new Set(evictedOrdinals);
  const minKept = sortedOrdinals[cutIndex]!;
  const deletions: PlannedRefDeletion[] = [];
  for (const entry of parsed) {
    if (entry.suffix.kind === "ordinal" && evictedSet.has(entry.suffix.ordinal)) {
      deletions.push({ ref: entry.ref, reason: "scope-limit" });
    } else if (entry.suffix.kind === "start" && entry.suffix.ordinal < minKept) {
      deletions.push({ ref: entry.ref, reason: "scope-limit" });
    }
  }
  return {
    deletions,
    markAllScopeRowsMissing: false,
    evictedOrdinals,
    removeCaptureIndex: false,
  };
}

function planLegacyThreadRefDeletions(input: {
  readonly refs: ReadonlyArray<string>;
  readonly legacyPrefix: string;
  readonly expiredBySettled: boolean;
  readonly maxRefsPerScope: number | null;
}): LegacyRefDeletionPlan {
  const parsed: Array<{ readonly ref: string; readonly turn: number }> = [];
  for (const ref of input.refs) {
    if (!ref.startsWith(input.legacyPrefix)) continue;
    const suffix = ref.slice(input.legacyPrefix.length);
    if (!LEGACY_TURN_SUFFIX.test(suffix)) continue;
    parsed.push({ ref, turn: Number(suffix) });
  }
  if (parsed.length === 0) {
    return { deletions: [] };
  }
  if (input.expiredBySettled) {
    return {
      deletions: parsed.map((entry) => ({ ref: entry.ref, reason: "settled-expiry" as const })),
    };
  }
  if (input.maxRefsPerScope === null) {
    return { deletions: [] };
  }
  const uniqueTurns = [...new Set(parsed.map((entry) => entry.turn))].sort((a, b) => a - b);
  if (uniqueTurns.length <= input.maxRefsPerScope) {
    return { deletions: [] };
  }
  const evictedSet = new Set(uniqueTurns.slice(0, uniqueTurns.length - input.maxRefsPerScope));
  return {
    deletions: parsed
      .filter((entry) => evictedSet.has(entry.turn))
      .map((entry) => ({ ref: entry.ref, reason: "scope-limit" as const })),
  };
}

interface Owner {
  readonly threadId: ThreadId;
  readonly parentThreadId: ThreadId | null;
}

const withOwnerLocks = <A, E, R>(
  threadCommands: ThreadCommandExecutor.ThreadCommandExecutor["Service"],
  owners: ReadonlyArray<Owner>,
  effect: Effect.Effect<A, E, R>,
) => {
  const pending = new Map(owners.map((owner) => [owner.threadId, owner]));
  const ordered: ThreadId[] = [];
  for (const id of [...pending.keys()].sort()) {
    const chain: ThreadId[] = [];
    let owner = pending.get(id);
    while (owner) {
      pending.delete(owner.threadId);
      chain.push(owner.threadId);
      owner = owner.parentThreadId === null ? undefined : pending.get(owner.parentThreadId);
    }
    ordered.push(...chain.reverse());
  }
  return ordered.reduceRight((locked, id) => threadCommands.withLock(id, locked), effect);
};

interface ForkEdgeRow extends CheckpointThreadActivityRow {
  readonly threadId: ThreadId;
  readonly deletedAt: string | null;
  readonly validPayload: number;
  readonly forkParentThreadId: ThreadId | null;
}

interface ScopeCandidateRow extends CheckpointThreadActivityRow {
  readonly threadId: ThreadId;
  readonly parentThreadId: ThreadId | null;
  readonly worktreePath: string | null;
  readonly workspaceRoot: string | null;
  readonly scopeId: string;
  readonly cwd: string | null;
}

interface EligibilityRow extends CheckpointThreadActivityRow {
  readonly threadId: ThreadId;
}

interface ScopeMeta {
  readonly scopeId: string;
  readonly threadId: ThreadId;
  readonly owner: Owner;
  readonly scopeRootPrefix: string;
  readonly ordinalPrefix: string;
  readonly expiredBySettled: boolean;
}

interface LegacyMeta {
  readonly threadId: ThreadId;
  readonly owner: Owner;
  readonly legacyPrefix: string;
  readonly expiredBySettled: boolean;
}

const readForkState = (sql: SqlClient.SqlClient) =>
  sql<ForkEdgeRow>`
    SELECT
      thread_id AS "threadId",
      deleted_at AS "deletedAt",
      json_valid(payload_json) AS "validPayload",
      CASE WHEN json_valid(payload_json) THEN
        CASE WHEN json_extract(payload_json, '$.forkedFrom.type') = 'run'
          THEN json_extract(payload_json, '$.forkedFrom.threadId') END
        ELSE (
          SELECT transfer.source_thread_id
          FROM orchestration_v2_projection_context_transfers AS transfer
          WHERE transfer.type = 'fork' AND transfer.target_thread_id = t.thread_id
          LIMIT 1
        )
      END AS "forkParentThreadId",
      archived_at AS "archivedAt",
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledAt') END AS "settledAt",
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledOverride') END AS "settledOverride",
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.activeRunId') END AS "activeRunId",
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.status') END AS status,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.latestUserMessageAt') END AS "latestUserMessageAt",
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.latestRunRequestedAt') END AS "latestRunRequestedAt",
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.latestRunStartedAt') END AS "latestRunStartedAt",
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.latestRunCompletedAt') END AS "latestRunCompletedAt"
    FROM orchestration_v2_projection_threads t
  `.pipe(NodeSqliteClient.readOnly);

const buildProtectedForkAncestors = (
  rows: ReadonlyArray<ForkEdgeRow>,
  nowMs: number,
  settledAfterDays: number | null,
) => {
  const forkParentByThreadId = new Map<ThreadId, ThreadId>();
  const liveNonExpired = new Set<ThreadId>();
  for (const row of rows) {
    if (row.forkParentThreadId !== null) {
      forkParentByThreadId.set(row.threadId, row.forkParentThreadId);
    }
    if (row.deletedAt === null) {
      if (row.validPayload !== 1 || !isThreadExpiredBySettled(row, nowMs, settledAfterDays)) {
        liveNonExpired.add(row.threadId);
      }
    }
  }
  return computeProtectedForkAncestors(liveNonExpired, forkParentByThreadId);
};

const deleteRefsInRepo = Effect.fn("LunaCheckpointRefRetention.deleteRefsInRepo")(function* (
  git: GitVcsDriver.GitVcsDriver["Service"],
  cwd: string,
  refs: ReadonlyArray<string>,
) {
  let deletedCount = 0;
  for (let start = 0; start < refs.length; start += DELETE_REF_BATCH_SIZE) {
    const chunk = refs.slice(start, start + DELETE_REF_BATCH_SIZE);
    const batch = yield* git.execute({
      operation: "LunaCheckpointRefRetention.deleteRefs",
      cwd,
      args: ["-c", "core.hooksPath=/dev/null", "update-ref", "--no-deref", "-z", "--stdin"],
      stdin: chunk.map((ref) => `delete ${ref}\0\0`).join(""),
      allowNonZeroExit: true,
    });
    if (batch.exitCode === 0) {
      deletedCount += chunk.length;
      continue;
    }
    for (const ref of chunk) {
      const single = yield* git.execute({
        operation: "LunaCheckpointRefRetention.deleteRef",
        cwd,
        args: ["-c", "core.hooksPath=/dev/null", "update-ref", "--no-deref", "-d", ref],
        allowNonZeroExit: true,
      });
      if (single.exitCode === 0) {
        deletedCount += 1;
      }
    }
  }
  return deletedCount;
});

const cleanupSubmoduleRefs = Effect.fn("LunaCheckpointRefRetention.cleanupSubmoduleRefs")(
  function* (input: {
    readonly git: GitVcsDriver.GitVcsDriver["Service"];
    readonly fs: FileSystem.FileSystem;
    readonly path: Path.Path;
    readonly cwd: string;
    readonly refs: ReadonlyArray<string>;
  }) {
    if (input.refs.length === 0) return;
    const topLevelResult = yield* input.git.execute({
      operation: "LunaCheckpointRefRetention.showTopLevel",
      cwd: input.cwd,
      args: ["rev-parse", "--path-format=absolute", "--show-toplevel"],
      allowNonZeroExit: true,
    });
    if (topLevelResult.exitCode !== 0 || topLevelResult.stdoutTruncated) return;
    const topLevel = topLevelResult.stdout.trim();
    if (topLevel.length === 0) return;
    if (!(yield* input.fs.exists(input.path.join(topLevel, ".gitmodules")))) return;
    const submodulesResult = yield* input.git.execute({
      operation: "LunaCheckpointRefRetention.listSubmodules",
      cwd: topLevel,
      args: ["submodule", "foreach", "--quiet", 'printf "%s\\0" "$displaypath"'],
      allowNonZeroExit: true,
    });
    if (submodulesResult.exitCode !== 0) return;
    const submodules = submodulesResult.stdout
      .split("\0")
      .filter((entry) => entry !== "" && !entry.startsWith("../"))
      .map((entry) => input.path.join(topLevel, entry));
    for (const submoduleCwd of submodules) {
      yield* deleteRefsInRepo(input.git, submoduleCwd, input.refs).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("lunacode submodule checkpoint ref cleanup failed", {
            cwd: submoduleCwd,
            cause,
          }),
        ),
      );
    }
  },
  (effect) =>
    effect.pipe(
      Effect.catch((cause) =>
        Effect.logWarning("lunacode submodule checkpoint inspection failed", { cause }),
      ),
    ),
);

export const pruneRetainedCheckpointRefs = Effect.fn(
  "LunaCheckpointRefRetention.pruneRetainedCheckpointRefs",
)(function* (input: {
  readonly service: LunaCheckpointCleanupConfigServiceShape;
  readonly nowMs: number;
  readonly sql: SqlClient.SqlClient;
  readonly git: GitVcsDriver.GitVcsDriver["Service"];
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly threadCommands: ThreadCommandExecutor.ThreadCommandExecutor["Service"];
}) {
  const config = yield* input.service
    .get()
    .pipe(Effect.orElseSucceed(() => DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG));

  const finishWith = (summary: Omit<LunaCheckpointCleanupLastRun, "finishedAt">) => {
    const result: LunaCheckpointCleanupLastRun = {
      finishedAt: DateTime.formatIso(DateTime.makeUnsafe(input.nowMs)),
      ...summary,
    };
    return input.service.recordLastRun(result).pipe(Effect.as(result));
  };

  if (config.settledAfterDays === null && config.maxRefsPerScope === null) {
    return yield* finishWith({
      removedRefs: 0,
      removedBySettledExpiry: 0,
      removedByScopeLimit: 0,
      updatedCheckpoints: 0,
      scannedRepositories: 0,
    });
  }

  const [forkRows, candidateRows] = yield* Effect.all([
    config.settledAfterDays === null
      ? Effect.succeed([] as ForkEdgeRow[])
      : readForkState(input.sql),
    input.sql<ScopeCandidateRow>`
      SELECT
        t.thread_id AS "threadId",
        json_extract(t.payload_json, '$.lineage.parentThreadId') AS "parentThreadId",
        json_extract(t.payload_json, '$.worktreePath') AS "worktreePath",
        p.workspace_root AS "workspaceRoot",
        t.archived_at AS "archivedAt",
        json_extract(t.payload_json, '$.settledAt') AS "settledAt",
        json_extract(t.payload_json, '$.settledOverride') AS "settledOverride",
        json_extract(t.payload_json, '$.activeRunId') AS "activeRunId",
        json_extract(t.payload_json, '$.status') AS status,
        json_extract(t.payload_json, '$.latestUserMessageAt') AS "latestUserMessageAt",
        json_extract(t.payload_json, '$.latestRunRequestedAt') AS "latestRunRequestedAt",
        json_extract(t.payload_json, '$.latestRunStartedAt') AS "latestRunStartedAt",
        json_extract(t.payload_json, '$.latestRunCompletedAt') AS "latestRunCompletedAt",
        s.scope_id AS "scopeId",
        json_extract(s.payload_json, '$.cwd') AS cwd
      FROM orchestration_v2_projection_threads t
      JOIN orchestration_v2_projection_checkpoint_scopes s
        ON s.thread_id = t.thread_id AND json_valid(s.payload_json)
      LEFT JOIN projection_projects p ON p.project_id = t.project_id
      WHERE t.deleted_at IS NULL
        AND json_valid(t.payload_json)
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_effect_outbox e
          WHERE e.thread_id = t.thread_id AND e.status IN ('pending', 'running')
        )
    `.pipe(NodeSqliteClient.readOnly),
  ]);

  const protectedForkAncestors =
    config.settledAfterDays === null
      ? new Set<ThreadId>()
      : buildProtectedForkAncestors(forkRows, input.nowMs, config.settledAfterDays);

  const scopeByRootPrefix = new Map<string, ScopeMeta>();
  const legacyByPrefix = new Map<string, LegacyMeta>();
  const targets = new Map<string, { scopePrefixes: Set<string>; legacyPrefixes: Set<string> }>();

  for (const row of candidateRows) {
    if (!isThreadIdleForCheckpointCleanup(row)) continue;
    const expiredBySettled =
      isThreadExpiredBySettled(row, input.nowMs, config.settledAfterDays) &&
      !protectedForkAncestors.has(row.threadId);
    if (!expiredBySettled && config.maxRefsPerScope === null) continue;

    const owner: Owner = { threadId: row.threadId, parentThreadId: row.parentThreadId };
    const ordinalPrefix = (yield* checkpointRefForScopeOrdinal({
      scopeId: CheckpointScopeId.make(row.scopeId),
      ordinalWithinScope: 0,
    })).slice(0, -1);
    const scopeRootPrefix = ordinalPrefix.slice(0, -"ordinal/".length);
    const legacyPrefix = `refs/t3/checkpoints/${Base64Url.encode(row.threadId)}/turn/`;

    scopeByRootPrefix.set(scopeRootPrefix, {
      scopeId: row.scopeId,
      threadId: row.threadId,
      owner,
      scopeRootPrefix,
      ordinalPrefix,
      expiredBySettled,
    });
    if (!legacyByPrefix.has(legacyPrefix)) {
      legacyByPrefix.set(legacyPrefix, {
        threadId: row.threadId,
        owner,
        legacyPrefix,
        expiredBySettled,
      });
    }

    for (const candidateCwd of [row.cwd, row.worktreePath, row.workspaceRoot]) {
      if (candidateCwd === null || isWslSharePath(candidateCwd)) continue;
      const key = input.path.resolve(candidateCwd);
      const entry = targets.get(key) ?? {
        scopePrefixes: new Set<string>(),
        legacyPrefixes: new Set<string>(),
      };
      entry.scopePrefixes.add(scopeRootPrefix);
      entry.legacyPrefixes.add(legacyPrefix);
      targets.set(key, entry);
    }
  }

  const repositories = new Map<
    string,
    { cwd: string; scopePrefixes: Set<string>; legacyPrefixes: Set<string> }
  >();
  for (const [cwd, entry] of targets) {
    yield* Effect.gen(function* () {
      if (!(yield* input.fs.exists(cwd))) return;
      const result = yield* input.git.execute({
        operation: "LunaCheckpointRefRetention.checkpointRepository",
        cwd,
        args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
        allowNonZeroExit: true,
      });
      if (result.exitCode !== 0) return;
      const commonDir = yield* input.fs.realPath(result.stdout.trim());
      const repo = repositories.get(commonDir) ?? {
        cwd,
        scopePrefixes: new Set<string>(),
        legacyPrefixes: new Set<string>(),
      };
      for (const prefix of entry.scopePrefixes) repo.scopePrefixes.add(prefix);
      for (const prefix of entry.legacyPrefixes) repo.legacyPrefixes.add(prefix);
      repositories.set(commonDir, repo);
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("lunacode checkpoint repository inspection failed", { cause }),
      ),
    );
  }

  let removedRefs = 0;
  let removedBySettledExpiry = 0;
  let removedByScopeLimit = 0;
  let updatedCheckpoints = 0;

  for (const [commonDir, repo] of repositories) {
    const totalPrefixes = repo.scopePrefixes.size + repo.legacyPrefixes.size;
    const patterns =
      totalPrefixes <= 64
        ? [
            ...[...repo.scopePrefixes].map((prefix) => prefix.slice(0, -1)),
            ...[...repo.legacyPrefixes].map((prefix) => prefix.slice(0, -1)),
          ]
        : ["refs/t3/checkpoints/", "refs/t3/orchestration-v2/checkpoints/"];

    const scopeRefs = new Map<string, string[]>();
    const legacyRefs = new Map<string, string[]>();
    const listed = yield* input.git
      .execute({
        operation: "LunaCheckpointRefRetention.listRefs",
        cwd: repo.cwd,
        args: ["for-each-ref", "--format=%(refname)", ...patterns],
        appendTruncationMarker: true,
        keepLineCallbacksAfterTruncation: true,
        progress: {
          onStdoutLine: (ref) => {
            if (ref.startsWith("refs/t3/orchestration-v2/checkpoints/")) {
              const marker = "/checkpoints/";
              const start = ref.indexOf(marker);
              const nextSlash = ref.indexOf("/", start + marker.length);
              if (nextSlash !== -1) {
                const scopeRoot = ref.slice(0, nextSlash + 1);
                if (repo.scopePrefixes.has(scopeRoot)) {
                  const bucket = scopeRefs.get(scopeRoot) ?? [];
                  bucket.push(ref);
                  scopeRefs.set(scopeRoot, bucket);
                }
              }
            } else if (ref.startsWith("refs/t3/checkpoints/")) {
              const legacyPrefix = ref.slice(0, ref.lastIndexOf("/") + 1);
              if (repo.legacyPrefixes.has(legacyPrefix)) {
                const bucket = legacyRefs.get(legacyPrefix) ?? [];
                bucket.push(ref);
                legacyRefs.set(legacyPrefix, bucket);
              }
            }
            return Effect.void;
          },
        },
      })
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning("lunacode checkpoint ref listing failed", { cause }),
        ),
      );
    if (!listed) continue;

    const scopePlans: Array<{ readonly meta: ScopeMeta; readonly plan: ScopeRefDeletionPlan }> = [];
    const legacyPlans: Array<{ readonly meta: LegacyMeta; readonly plan: LegacyRefDeletionPlan }> =
      [];
    const affectedOwners = new Map<ThreadId, Owner>();

    for (const prefix of repo.scopePrefixes) {
      const meta = scopeByRootPrefix.get(prefix);
      if (meta === undefined) continue;
      const plan = planScopeRefDeletions({
        refs: scopeRefs.get(prefix) ?? [],
        scopeRootPrefix: prefix,
        expiredBySettled: meta.expiredBySettled,
        maxRefsPerScope: config.maxRefsPerScope,
      });
      if (plan.deletions.length > 0) {
        scopePlans.push({ meta, plan });
        affectedOwners.set(meta.threadId, meta.owner);
      }
    }

    for (const prefix of repo.legacyPrefixes) {
      const meta = legacyByPrefix.get(prefix);
      if (meta === undefined) continue;
      const plan = planLegacyThreadRefDeletions({
        refs: legacyRefs.get(prefix) ?? [],
        legacyPrefix: prefix,
        expiredBySettled: meta.expiredBySettled,
        maxRefsPerScope: config.maxRefsPerScope,
      });
      if (plan.deletions.length > 0) {
        legacyPlans.push({ meta, plan });
        affectedOwners.set(meta.threadId, meta.owner);
      }
    }

    if (affectedOwners.size === 0) continue;

    const affectedIds = [...affectedOwners.keys()];
    yield* withOwnerLocks(
      input.threadCommands,
      [...affectedOwners.values()],
      Effect.gen(function* () {
        const [freshRows, freshForkRows] = yield* Effect.all([
          input.sql<EligibilityRow>`
            SELECT
              t.thread_id AS "threadId",
              t.archived_at AS "archivedAt",
              json_extract(t.payload_json, '$.settledAt') AS "settledAt",
              json_extract(t.payload_json, '$.settledOverride') AS "settledOverride",
              json_extract(t.payload_json, '$.activeRunId') AS "activeRunId",
              json_extract(t.payload_json, '$.status') AS status,
              json_extract(t.payload_json, '$.latestUserMessageAt') AS "latestUserMessageAt",
              json_extract(t.payload_json, '$.latestRunRequestedAt') AS "latestRunRequestedAt",
              json_extract(t.payload_json, '$.latestRunStartedAt') AS "latestRunStartedAt",
              json_extract(t.payload_json, '$.latestRunCompletedAt') AS "latestRunCompletedAt"
            FROM orchestration_v2_projection_threads t
            WHERE ${input.sql.in("t.thread_id", affectedIds)}
              AND t.deleted_at IS NULL
              AND json_valid(t.payload_json)
              AND NOT EXISTS (
                SELECT 1 FROM orchestration_v2_effect_outbox e
                WHERE e.thread_id = t.thread_id AND e.status IN ('pending', 'running')
              )
          `.pipe(NodeSqliteClient.readOnly),
          config.settledAfterDays === null
            ? Effect.succeed([] as ForkEdgeRow[])
            : readForkState(input.sql),
        ]);
        const freshByThreadId = new Map(freshRows.map((row) => [row.threadId, row]));
        const freshProtected =
          config.settledAfterDays === null
            ? new Set<ThreadId>()
            : buildProtectedForkAncestors(freshForkRows, input.nowMs, config.settledAfterDays);

        const isStillAllowed = (threadId: ThreadId, needsSettledExpiry: boolean) => {
          const fresh = freshByThreadId.get(threadId);
          if (fresh === undefined || !isThreadIdleForCheckpointCleanup(fresh)) return false;
          if (!needsSettledExpiry) return true;
          return (
            isThreadExpiredBySettled(fresh, input.nowMs, config.settledAfterDays) &&
            !freshProtected.has(threadId)
          );
        };

        const activeScopePlans = scopePlans.filter(({ meta }) =>
          isStillAllowed(meta.threadId, meta.expiredBySettled),
        );
        const activeLegacyPlans = legacyPlans.filter(({ meta }) =>
          isStillAllowed(meta.threadId, meta.expiredBySettled),
        );

        const refsToDelete: PlannedRefDeletion[] = [];
        const expiredOrdinalPrefixes: string[] = [];
        for (const { meta, plan } of activeScopePlans) {
          refsToDelete.push(...plan.deletions);
          if (plan.removeCaptureIndex) expiredOrdinalPrefixes.push(meta.ordinalPrefix);
        }
        for (const { plan } of activeLegacyPlans) {
          refsToDelete.push(...plan.deletions);
        }
        if (refsToDelete.length === 0) return;

        if (expiredOrdinalPrefixes.length > 0) {
          yield* CheckpointCaptureIndex.removeForScopes(
            input.fs,
            input.path,
            commonDir,
            expiredOrdinalPrefixes,
          );
        }

        const uniqueRefs = [...new Set(refsToDelete.map((entry) => entry.ref))];
        const settledRefs = new Set(
          refsToDelete
            .filter((entry) => entry.reason === "settled-expiry")
            .map((entry) => entry.ref),
        );
        const deletedCount = yield* deleteRefsInRepo(input.git, repo.cwd, uniqueRefs);
        if (deletedCount > 0) {
          removedRefs += deletedCount;
          if (deletedCount === uniqueRefs.length) {
            for (const ref of uniqueRefs) {
              if (settledRefs.has(ref)) removedBySettledExpiry += 1;
              else removedByScopeLimit += 1;
            }
          } else {
            removedBySettledExpiry += Math.min(deletedCount, settledRefs.size);
            removedByScopeLimit += Math.max(0, deletedCount - settledRefs.size);
          }
          yield* cleanupSubmoduleRefs({
            git: input.git,
            fs: input.fs,
            path: input.path,
            cwd: repo.cwd,
            refs: uniqueRefs,
          });
        }

        for (const { meta, plan } of activeScopePlans) {
          if (plan.markAllScopeRowsMissing) {
            yield* input.sql.withTransaction(
              Effect.gen(function* () {
                yield* input.sql`
                  UPDATE orchestration_v2_projection_checkpoints
                  SET status = 'missing',
                    payload_json = json_set(payload_json, '$.status', 'missing')
                  WHERE scope_id = ${meta.scopeId}
                    AND thread_id = ${meta.threadId}
                    AND status = 'ready'
                    AND json_valid(payload_json)
                `;
                const changed = yield* input.sql<{ readonly count: number }>`
                  SELECT changes() AS count
                `;
                updatedCheckpoints += changed[0]?.count ?? 0;
              }),
            );
            yield* Effect.yieldNow;
            continue;
          }
          for (
            let start = 0;
            start < plan.evictedOrdinals.length;
            start += CHECKPOINT_ROW_BATCH_SIZE
          ) {
            const batch = plan.evictedOrdinals.slice(start, start + CHECKPOINT_ROW_BATCH_SIZE);
            yield* input.sql.withTransaction(
              Effect.gen(function* () {
                yield* input.sql`
                  UPDATE orchestration_v2_projection_checkpoints
                  SET status = 'missing',
                    payload_json = json_set(payload_json, '$.status', 'missing')
                  WHERE scope_id = ${meta.scopeId}
                    AND thread_id = ${meta.threadId}
                    AND ${input.sql.in("ordinal_within_scope", batch)}
                    AND status = 'ready'
                    AND json_valid(payload_json)
                `;
                const changed = yield* input.sql<{ readonly count: number }>`
                  SELECT changes() AS count
                `;
                updatedCheckpoints += changed[0]?.count ?? 0;
              }),
            );
            yield* Effect.yieldNow;
          }
        }
      }),
    ).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("lunacode checkpoint ref retention failed for repository", { cause }),
      ),
    );
  }

  const summary = yield* finishWith({
    removedRefs,
    removedBySettledExpiry,
    removedByScopeLimit,
    updatedCheckpoints,
    scannedRepositories: repositories.size,
  });

  if (summary.removedRefs > 0) {
    yield* Effect.logInfo("lunacode checkpoint ref retention removed refs", summary);
  }
  return summary;
});
