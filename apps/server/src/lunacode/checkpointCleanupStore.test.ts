import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG,
  type LunaCheckpointCleanupLastRun,
} from "@t3tools/contracts/lunaCheckpointCleanup";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as LunaCheckpointCleanupStore from "./checkpointCleanupStore.ts";

function withStoreLayer(stateDir: string) {
  const configLayer = ServerConfig.layerTest(process.cwd(), stateDir);
  return LunaCheckpointCleanupStore.layer.pipe(
    Layer.provideMerge(configLayer),
    Layer.provideMerge(NodeServices.layer),
  );
}

describe("LunaCheckpointCleanupStore", () => {
  it.effect("defaults to 14 days and 20 refs per scope when config file does not exist", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectoryScoped();
      const config = yield* Effect.gen(function* () {
        const store = yield* LunaCheckpointCleanupStore.LunaCheckpointCleanupConfigService;
        return yield* store.get();
      }).pipe(Effect.provide(withStoreLayer(tmpDir)));

      assert.deepStrictEqual(config, DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG);
      assert.strictEqual(config.settledAfterDays, 14);
      assert.strictEqual(config.maxRefsPerScope, 20);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("falls back cleanly to defaults when config JSON is corrupt", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tmpDir = yield* fs.makeTempDirectoryScoped();
      const lunaDir = path.join(tmpDir, "lunacode");
      yield* fs.makeDirectory(lunaDir, { recursive: true });
      yield* fs.writeFileString(path.join(lunaDir, "checkpoint-cleanup.json"), "{broken json");

      const config = yield* Effect.gen(function* () {
        const store = yield* LunaCheckpointCleanupStore.LunaCheckpointCleanupConfigService;
        return yield* store.get();
      }).pipe(Effect.provide(withStoreLayer(tmpDir)));

      assert.deepStrictEqual(config, DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "persists updates atomically, supports disabling with null, and reloads from disk",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped();

        const updated = yield* Effect.gen(function* () {
          const store = yield* LunaCheckpointCleanupStore.LunaCheckpointCleanupConfigService;
          yield* store.update({ settledAfterDays: 30, maxRefsPerScope: 50 });
          return yield* store.update({ settledAfterDays: null });
        }).pipe(Effect.provide(withStoreLayer(tmpDir)));

        assert.strictEqual(updated.settledAfterDays, null);
        assert.strictEqual(updated.maxRefsPerScope, 50);

        const reloaded = yield* Effect.gen(function* () {
          const store = yield* LunaCheckpointCleanupStore.LunaCheckpointCleanupConfigService;
          return yield* store.get();
        }).pipe(Effect.provide(withStoreLayer(tmpDir)));
        assert.deepStrictEqual(reloaded, updated);

        const disabledAndReenabled = yield* Effect.gen(function* () {
          const store = yield* LunaCheckpointCleanupStore.LunaCheckpointCleanupConfigService;
          const bothDisabled = yield* store.update({ maxRefsPerScope: null });
          assert.deepStrictEqual(bothDisabled, { settledAfterDays: null, maxRefsPerScope: null });
          return yield* store.update({ settledAfterDays: 7, maxRefsPerScope: 10 });
        }).pipe(Effect.provide(withStoreLayer(tmpDir)));
        assert.deepStrictEqual(disabledAndReenabled, { settledAfterDays: 7, maxRefsPerScope: 10 });
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("publishes changes on subscribeChanges and round-trips lastRun", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectoryScoped();

      const result = yield* Effect.gen(function* () {
        const store = yield* LunaCheckpointCleanupStore.LunaCheckpointCleanupConfigService;
        assert.strictEqual(yield* store.getLastRun(), null);
        const changes = yield* store.subscribeChanges;
        const fiber = yield* Stream.take(changes, 1).pipe(Stream.runCollect, Effect.forkScoped);
        yield* Effect.yieldNow;
        yield* store.update({ maxRefsPerScope: 12 });
        const emitted = yield* Fiber.await(fiber);

        const run: LunaCheckpointCleanupLastRun = {
          finishedAt: "2026-12-30T10:00:00.000Z",
          removedRefs: 8,
          removedBySettledExpiry: 5,
          removedByScopeLimit: 3,
          updatedCheckpoints: 6,
          scannedRepositories: 2,
        };
        yield* store.recordLastRun(run);
        return { emitted, lastRun: yield* store.getLastRun(), expectedRun: run };
      }).pipe(Effect.scoped, Effect.provide(withStoreLayer(tmpDir)));

      assert.strictEqual(result.emitted._tag, "Success");
      if (result.emitted._tag === "Success") {
        assert.deepStrictEqual(result.emitted.value, [
          { settledAfterDays: 14, maxRefsPerScope: 12 },
        ]);
      }
      assert.deepStrictEqual(result.lastRun, result.expectedRun);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
