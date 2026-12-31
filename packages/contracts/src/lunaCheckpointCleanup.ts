import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { NonNegativeInt } from "./baseSchemas.ts";

export const MIN_CHECKPOINT_SETTLED_DAYS = 1;
export const MAX_CHECKPOINT_SETTLED_DAYS = 3650;
export const DEFAULT_CHECKPOINT_SETTLED_DAYS = 14;

export const MIN_CHECKPOINT_REFS_PER_SCOPE = 2;
export const MAX_CHECKPOINT_REFS_PER_SCOPE = 500;
export const DEFAULT_CHECKPOINT_REFS_PER_SCOPE = 20;

export const LunaCheckpointRetentionDays = Schema.NullOr(
  Schema.Int.check(
    Schema.isBetween({
      minimum: MIN_CHECKPOINT_SETTLED_DAYS,
      maximum: MAX_CHECKPOINT_SETTLED_DAYS,
    }),
  ),
);
export type LunaCheckpointRetentionDays = typeof LunaCheckpointRetentionDays.Type;

export const LunaCheckpointMaxRefsPerScope = Schema.NullOr(
  Schema.Int.check(
    Schema.isBetween({
      minimum: MIN_CHECKPOINT_REFS_PER_SCOPE,
      maximum: MAX_CHECKPOINT_REFS_PER_SCOPE,
    }),
  ),
);
export type LunaCheckpointMaxRefsPerScope = typeof LunaCheckpointMaxRefsPerScope.Type;

export const LunaCheckpointCleanupConfig = Schema.Struct({
  settledAfterDays: LunaCheckpointRetentionDays.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_CHECKPOINT_SETTLED_DAYS as number | null)),
  ),
  maxRefsPerScope: LunaCheckpointMaxRefsPerScope.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_CHECKPOINT_REFS_PER_SCOPE as number | null)),
  ),
});
export type LunaCheckpointCleanupConfig = typeof LunaCheckpointCleanupConfig.Type;

export const DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG: LunaCheckpointCleanupConfig =
  Schema.decodeSync(LunaCheckpointCleanupConfig)({});

export const LunaCheckpointCleanupLastRun = Schema.Struct({
  finishedAt: Schema.String,
  removedRefs: NonNegativeInt,
  removedBySettledExpiry: NonNegativeInt,
  removedByScopeLimit: NonNegativeInt,
  updatedCheckpoints: NonNegativeInt,
  scannedRepositories: NonNegativeInt,
});
export type LunaCheckpointCleanupLastRun = typeof LunaCheckpointCleanupLastRun.Type;

export const LunaCheckpointCleanupGetInput = Schema.Struct({});
export type LunaCheckpointCleanupGetInput = typeof LunaCheckpointCleanupGetInput.Type;

export const LunaCheckpointCleanupGetResult = Schema.Struct({
  config: LunaCheckpointCleanupConfig,
  lastRun: Schema.NullOr(LunaCheckpointCleanupLastRun),
});
export type LunaCheckpointCleanupGetResult = typeof LunaCheckpointCleanupGetResult.Type;

export const LunaCheckpointCleanupUpdateInput = Schema.Struct({
  settledAfterDays: Schema.optional(LunaCheckpointRetentionDays),
  maxRefsPerScope: Schema.optional(LunaCheckpointMaxRefsPerScope),
});
export type LunaCheckpointCleanupUpdateInput = typeof LunaCheckpointCleanupUpdateInput.Type;

export const LunaCheckpointCleanupUpdateResult = Schema.Struct({
  config: LunaCheckpointCleanupConfig,
  lastRun: Schema.NullOr(LunaCheckpointCleanupLastRun),
});
export type LunaCheckpointCleanupUpdateResult = typeof LunaCheckpointCleanupUpdateResult.Type;

export const LunaCheckpointCleanupRunNowInput = Schema.Struct({});
export type LunaCheckpointCleanupRunNowInput = typeof LunaCheckpointCleanupRunNowInput.Type;

export const LunaCheckpointCleanupRunNowResult = Schema.Struct({
  config: LunaCheckpointCleanupConfig,
  lastRun: LunaCheckpointCleanupLastRun,
});
export type LunaCheckpointCleanupRunNowResult = typeof LunaCheckpointCleanupRunNowResult.Type;

export class LunaCheckpointCleanupError extends Schema.TaggedError<LunaCheckpointCleanupError>()(
  "LunaCheckpointCleanupError",
  {
    message: Schema.String,
  },
) {}
