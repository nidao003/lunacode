import type { LunaStorageBucketStats } from "@t3tools/contracts/lunaStorageStats";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { measureDirectoryBytes } from "./worktreeCow.ts";

const MAX_BUCKET_ENTRIES = 15_000;
const MAX_BUCKET_DEPTH = 12;

const measureFiles = Effect.fn("LunaStorageStats.measureFiles")(function* (
  paths: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  let bytes = 0;
  let entryCount = 0;
  let exists = false;
  for (const filePath of paths) {
    const info = yield* fs.stat(filePath).pipe(Effect.orElseSucceed(() => null));
    if (info !== null && info.type === "File") {
      exists = true;
      bytes += Number(info.size);
      entryCount += 1;
    }
  }
  return { bytes, entryCount, truncated: false, exists };
});

export const inspectLunaStorageStats = Effect.fn("LunaStorageStats.inspect")(function* (input: {
  readonly stateDir: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const { stateDir } = input;

  const dbStats = yield* measureFiles([
    pathService.join(stateDir, "statev2.sqlite"),
    pathService.join(stateDir, "statev2.sqlite-wal"),
    pathService.join(stateDir, "statev2.sqlite-shm"),
  ]);

  const dirSpecs: ReadonlyArray<{
    readonly key: LunaStorageBucketStats["key"];
    readonly label: string;
    readonly dirName: string;
  }> = [
    { key: "attachments", label: "附件缓存", dirName: "attachments" },
    { key: "lunacode", label: "LunaCode 配置与数据", dirName: "lunacode" },
    { key: "worktrees", label: "托管工作树与检出缓存", dirName: "worktrees" },
  ];

  const dirBuckets: LunaStorageBucketStats[] = [];
  for (const spec of dirSpecs) {
    const dirPath = pathService.join(stateDir, spec.dirName);
    const exists = yield* fs.exists(dirPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      dirBuckets.push({
        key: spec.key,
        label: spec.label,
        bytes: 0,
        entryCount: 0,
        truncated: false,
        exists: false,
      });
      continue;
    }
    const measured = yield* measureDirectoryBytes(dirPath, {
      maxEntries: MAX_BUCKET_ENTRIES,
      maxDepth: MAX_BUCKET_DEPTH,
    });
    dirBuckets.push({
      key: spec.key,
      label: spec.label,
      bytes: measured.bytes,
      entryCount: measured.entryCount,
      truncated: measured.truncated,
      exists: true,
    });
  }

  const buckets: ReadonlyArray<LunaStorageBucketStats> = [
    {
      key: "database",
      label: "会话数据库 (statev2.sqlite)",
      ...dbStats,
    },
    ...dirBuckets,
  ];

  const totalBytes = buckets.reduce((sum, bucket) => sum + bucket.bytes, 0);
  const measuredAt = DateTime.formatIso(yield* DateTime.now);

  return {
    stateDir,
    totalBytes,
    measuredAt,
    buckets,
  };
});
