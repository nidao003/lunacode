import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";

import {
  hydrateWorktreeIncludePaths,
  measureDirectoryBytes,
  parseWorktreeIncludeEntries,
} from "./worktreeCow.ts";

it("parseWorktreeIncludeEntries rejects traversal, absolute paths, comments, and .git", () => {
  const parsed = parseWorktreeIncludeEntries(`
    # comment line
    .env.local
    packages/app/node_modules/
    ../escape
    /etc/passwd
    C:\\windows\\system32
    .git/config
    foo/../bar
    .env.local
  `);
  assert.deepEqual(parsed, [".env.local", "packages/app/node_modules"]);
});

it.effect("measureDirectoryBytes counts files within bounds without following symlinks", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "luna-measure-" });
    const nested = path.join(root, "sub");
    const outside = yield* fs.makeTempDirectoryScoped({ prefix: "luna-outside-" });
    yield* fs.makeDirectory(nested, { recursive: true });
    yield* fs.writeFileString(path.join(root, "a.txt"), "hello");
    yield* fs.writeFileString(path.join(nested, "b.txt"), "world!");
    yield* fs.writeFileString(path.join(outside, "huge.bin"), "x".repeat(4096));
    yield* fs.symlink(path.join(outside, "huge.bin"), path.join(root, "link.bin"));

    const measured = yield* measureDirectoryBytes(root, { maxEntries: 100, maxDepth: 4 });
    assert.equal(measured.bytes, 11);
    assert.equal(measured.truncated, false);
    assert.isTrue(measured.entryCount >= 3);

    const capped = yield* measureDirectoryBytes(root, { maxEntries: 1, maxDepth: 4 });
    assert.equal(capped.truncated, true);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "hydrateWorktreeIncludePaths skips escaping symlinks and safely clones local entries",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sourceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "luna-cow-src-" });
      const worktreeRoot = yield* fs.makeTempDirectoryScoped({ prefix: "luna-cow-wt-" });
      const outside = yield* fs.makeTempDirectoryScoped({ prefix: "luna-cow-out-" });

      yield* fs.makeDirectory(path.join(sourceRoot, ".t3"), { recursive: true });
      yield* fs.writeFileString(path.join(sourceRoot, ".env.local"), "TOKEN=demo\n");
      yield* fs.writeFileString(path.join(outside, "secret.txt"), "nope");
      yield* fs.symlink(path.join(outside, "secret.txt"), path.join(sourceRoot, "escape-link"));
      yield* fs.writeFileString(
        path.join(sourceRoot, ".t3", "worktree-include"),
        ".env.local\nescape-link\nmissing-dir\n../bad\n",
      );

      const result = yield* hydrateWorktreeIncludePaths({ sourceRoot, worktreeRoot });
      const platform = yield* HostProcess.Platform;
      assert.include(result.skipped, "escape-link");
      assert.include(result.skipped, "missing-dir");
      if (platform === "darwin") {
        assert.isTrue(
          result.hydrated.includes(".env.local") ||
            result.failed.some((item) => item.entry === ".env.local"),
        );
        if (result.hydrated.includes(".env.local")) {
          assert.equal(
            yield* fs.readFileString(path.join(worktreeRoot, ".env.local")),
            "TOKEN=demo\n",
          );
        }
      }
      assert.isFalse(yield* fs.exists(path.join(worktreeRoot, "escape-link")));
    }).pipe(Effect.provide(NodeServices.layer)),
);
