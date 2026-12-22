import * as Schema from "effect/Schema";
import { NonNegativeInt } from "./baseSchemas.ts";

export const LunaStorageBucketStats = Schema.Struct({
  key: Schema.Literals(["database", "attachments", "lunacode", "worktrees"]),
  label: Schema.String,
  bytes: NonNegativeInt,
  entryCount: NonNegativeInt,
  truncated: Schema.Boolean,
  exists: Schema.Boolean,
});
export type LunaStorageBucketStats = typeof LunaStorageBucketStats.Type;

export const LunaStorageStatsResult = Schema.Struct({
  stateDir: Schema.String,
  totalBytes: NonNegativeInt,
  measuredAt: Schema.String,
  buckets: Schema.Array(LunaStorageBucketStats),
});
export type LunaStorageStatsResult = typeof LunaStorageStatsResult.Type;

export class LunaStorageStatsError extends Schema.TaggedError<LunaStorageStatsError>()(
  "LunaStorageStatsError",
  {
    message: Schema.String,
  },
) {}
