import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { inspectLunaStorageStats } from "./storageStats.ts";

it.effect("inspectLunaStorageStats summarizes database, attachments, and lunacode buckets", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "luna-storage-stats-" });
    yield* fs.makeDirectory(path.join(stateDir, "attachments"), { recursive: true });
    yield* fs.makeDirectory(path.join(stateDir, "lunacode"), { recursive: true });
    yield* fs.writeFileString(path.join(stateDir, "statev2.sqlite"), "db-bytes");
    yield* fs.writeFileString(path.join(stateDir, "statev2.sqlite-wal"), "wal");
    yield* fs.writeFileString(path.join(stateDir, "attachments", "img.png"), "123456");
    yield* fs.writeFileString(path.join(stateDir, "lunacode", "policy.json"), "{}");

    const stats = yield* inspectLunaStorageStats({ stateDir });
    assert.equal(stats.stateDir, stateDir);
    assert.equal(stats.totalBytes, 8 + 3 + 6 + 2);
    assert.equal(stats.buckets.find((b) => b.key === "database")?.bytes, 11);
    assert.equal(stats.buckets.find((b) => b.key === "attachments")?.bytes, 6);
    assert.equal(stats.buckets.find((b) => b.key === "lunacode")?.bytes, 2);
    assert.equal(stats.buckets.find((b) => b.key === "worktrees")?.exists, false);
  }).pipe(Effect.provide(NodeServices.layer)),
);
