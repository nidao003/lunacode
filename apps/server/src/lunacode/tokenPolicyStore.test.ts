import { assert, describe, it } from "@effect/vitest";
import { DEFAULT_LUNA_TOKEN_POLICY_SETTINGS } from "@t3tools/contracts/lunaTokenPolicy";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { resolveAutoNamingMode } from "./backgroundNamingPolicy.ts";
import * as LunaTokenPolicyStore from "./tokenPolicyStore.ts";

function withPolicyLayer(stateDir: string) {
  const configLayer = ServerConfig.layerTest(process.cwd(), stateDir);
  return LunaTokenPolicyStore.layer.pipe(
    Layer.provideMerge(configLayer),
    Layer.provideMerge(NodeServices.layer),
  );
}

describe("LunaTokenPolicyStore", () => {
  it.effect("defaults to eco preset when token-policy.json does not exist", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectoryScoped();
      const policy = yield* Effect.gen(function* () {
        const store = yield* LunaTokenPolicyStore.LunaTokenPolicyService;
        return yield* store.get();
      }).pipe(Effect.provide(withPolicyLayer(tmpDir)));

      assert.deepStrictEqual(policy, DEFAULT_LUNA_TOKEN_POLICY_SETTINGS);
      assert.strictEqual(policy.preset, "eco");
      assert.strictEqual(policy.promptSuggestionsEnabled, false);
      assert.strictEqual(policy.claudeForceToolSearch, true);
      assert.strictEqual(policy.claudeSubagentCacheTtl, "5m");
      assert.strictEqual(policy.autoNamingMode, "local");
      assert.strictEqual(policy.codexDeferredProxyMcp, true);
      assert.strictEqual(policy.defaultReasoningEffortOverride, "medium");
      assert.strictEqual(resolveAutoNamingMode(), "local");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("falls back cleanly to defaults when token-policy.json is corrupt", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tmpDir = yield* fs.makeTempDirectoryScoped();
      const lunaDir = path.join(tmpDir, "lunacode");
      yield* fs.makeDirectory(lunaDir, { recursive: true });
      yield* fs.writeFileString(path.join(lunaDir, "token-policy.json"), "{broken json");

      const policy = yield* Effect.gen(function* () {
        const store = yield* LunaTokenPolicyStore.LunaTokenPolicyService;
        return yield* store.get();
      }).pipe(Effect.provide(withPolicyLayer(tmpDir)));

      assert.deepStrictEqual(policy, DEFAULT_LUNA_TOKEN_POLICY_SETTINGS);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("persists updates atomically, applies presets, and keeps operationModelOverrides", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectoryScoped();
      const namingModel: ModelSelection = {
        instanceId: ProviderInstanceId.make("claudeCode"),
        model: "claude-haiku-4-5",
      };

      const afterUpdate = yield* Effect.gen(function* () {
        const store = yield* LunaTokenPolicyStore.LunaTokenPolicyService;
        yield* store.update({
          operationModelOverrides: { naming: namingModel },
        });
        return yield* store.update({
          applyPreset: "balanced",
        });
      }).pipe(Effect.provide(withPolicyLayer(tmpDir)));

      assert.strictEqual(afterUpdate.preset, "balanced");
      assert.strictEqual(afterUpdate.autoNamingMode, "ai-merged");
      assert.strictEqual(afterUpdate.codexDeferredProxyMcp, false);
      assert.strictEqual(afterUpdate.defaultReasoningEffortOverride, "off");
      assert.deepStrictEqual(afterUpdate.operationModelOverrides.naming, namingModel);
      assert.strictEqual(resolveAutoNamingMode(), "ai-merged");

      const reloaded = yield* Effect.gen(function* () {
        const store = yield* LunaTokenPolicyStore.LunaTokenPolicyService;
        return yield* store.get();
      }).pipe(Effect.provide(withPolicyLayer(tmpDir)));

      assert.deepStrictEqual(reloaded, afterUpdate);

      // Verify preset switch to upstream and clearing override.
      const upstream = yield* Effect.gen(function* () {
        const store = yield* LunaTokenPolicyStore.LunaTokenPolicyService;
        return yield* store.update({
          applyPreset: "upstream",
          operationModelOverrides: { naming: null },
        });
      }).pipe(Effect.provide(withPolicyLayer(tmpDir)));

      assert.strictEqual(upstream.preset, "upstream");
      assert.strictEqual(upstream.promptSuggestionsEnabled, true);
      assert.strictEqual(upstream.claudeForceToolSearch, false);
      assert.strictEqual(upstream.claudeSubagentCacheTtl, "inherit");
      assert.strictEqual(upstream.operationModelOverrides.naming, null);

      // Reset module-level cache back to default eco so other suites in same worker stay deterministic.
      yield* Effect.gen(function* () {
        const store = yield* LunaTokenPolicyStore.LunaTokenPolicyService;
        yield* store.update({ applyPreset: "eco" });
      }).pipe(Effect.provide(withPolicyLayer(tmpDir)));
      assert.strictEqual(resolveAutoNamingMode(), "local");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("synchronizes promptSuggestionsEnabled bidirectionally with ServerSettings", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectoryScoped();
      const configLayer = ServerConfig.layerTest(process.cwd(), tmpDir);

      // Phase 1: persist preset="upstream" (promptSuggestionsEnabled: true) via real policy store.
      yield* Effect.gen(function* () {
        const policyStore = yield* LunaTokenPolicyStore.LunaTokenPolicyService;
        yield* policyStore.update({ applyPreset: "upstream" });
      }).pipe(Effect.provide(withPolicyLayer(tmpDir)));

      // Phase 2: boot with ServerSettings starting at false; startup sync pushes true.
      const serverSettingsLayer = ServerSettings.layerTest({
        promptSuggestionsEnabled: false,
      });
      const combinedLayer = LunaTokenPolicyStore.layer.pipe(
        Layer.provideMerge(serverSettingsLayer),
        Layer.provideMerge(configLayer),
        Layer.provideMerge(NodeServices.layer),
      );

      yield* Effect.gen(function* () {
        const settingsService = yield* ServerSettings.ServerSettingsService;
        const policyStore = yield* LunaTokenPolicyStore.LunaTokenPolicyService;

        // Startup tap synced ServerSettings.promptSuggestionsEnabled -> true.
        assert.strictEqual((yield* settingsService.getSettings).promptSuggestionsEnabled, true);

        // Policy update syncs back to ServerSettings.promptSuggestionsEnabled -> false.
        yield* policyStore.update({ applyPreset: "eco" });
        assert.strictEqual((yield* settingsService.getSettings).promptSuggestionsEnabled, false);

        // Updating via policyStore preserves bidirectional idempotent state.
        yield* policyStore.update({ promptSuggestionsEnabled: true });
        assert.strictEqual((yield* settingsService.getSettings).promptSuggestionsEnabled, true);
        assert.strictEqual((yield* policyStore.get()).promptSuggestionsEnabled, true);

        // Reset module-level cache back to eco.
        yield* policyStore.update({ applyPreset: "eco" });
      }).pipe(Effect.provide(combinedLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
