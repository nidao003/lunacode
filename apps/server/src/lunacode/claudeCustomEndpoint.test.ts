import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import { compileClaudeModelSelection } from "../claudeModelOptions.ts";
import {
  BUNDLED_CLAUDE_MODEL_CATALOG,
  resolveClaudeCatalogApiModelId,
} from "../provider/ClaudeModelCatalog.ts";
import {
  applyClaudeRemappedModelRoutes,
  claudeEnvSourcesEndpointFingerprint,
  claudeSettingsEndpointFingerprint,
  extractClaudeModelEnv,
  resolveClaudeRemappedModels,
} from "./claudeCustomEndpoint.ts";

describe("claudeCustomEndpoint", () => {
  it("keeps official Anthropic login untouched", () => {
    const result = resolveClaudeRemappedModels({
      catalog: BUNDLED_CLAUDE_MODEL_CATALOG,
      customApiEndpoint: false,
      reported: [
        {
          value: "default",
          resolvedModel: "claude-opus-5-6",
          displayName: "Default (recommended)",
        },
        { value: "opus", resolvedModel: "claude-opus-5-6", displayName: "Opus 5.6" },
        { value: "sonnet", resolvedModel: "claude-sonnet-5-6", displayName: "Sonnet 5.6" },
        { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku 5.5" },
        { value: "fable", resolvedModel: "claude-fable-5-2", displayName: "Fable 5.2" },
      ],
    });
    assert.strictEqual(result.active, false);
    assert.deepStrictEqual(result.entries, []);
    assert.strictEqual(
      applyClaudeRemappedModelRoutes(BUNDLED_CLAUDE_MODEL_CATALOG, result),
      BUNDLED_CLAUDE_MODEL_CATALOG,
    );
  });

  it("keeps transparent Claude relay and Bedrock/Vertex untouched", () => {
    const relay = resolveClaudeRemappedModels({
      catalog: BUNDLED_CLAUDE_MODEL_CATALOG,
      customApiEndpoint: true,
      settingsEnv: { ANTHROPIC_BASE_URL: "https://relay.example/api" },
      reported: [
        {
          value: "default",
          resolvedModel: "claude-opus-5-6",
          displayName: "Default (recommended)",
        },
        { value: "opus", resolvedModel: "claude-opus-5-6", displayName: "Opus 5.6" },
        { value: "sonnet", resolvedModel: "claude-sonnet-5-6", displayName: "Sonnet 5.6" },
      ],
    });
    assert.strictEqual(relay.active, false);

    const bedrock = resolveClaudeRemappedModels({
      catalog: BUNDLED_CLAUDE_MODEL_CATALOG,
      customApiEndpoint: true,
      reported: [
        {
          value: "default",
          resolvedModel: "global.anthropic.claude-opus-5-5",
          displayName: "Opus",
        },
        { value: "opus", resolvedModel: "global.anthropic.claude-opus-5-5", displayName: "Opus" },
        {
          value: "sonnet",
          resolvedModel: "us.anthropic.claude-sonnet-5-5[1m]",
          displayName: "Sonnet",
        },
        {
          value: "haiku",
          resolvedModel: "us.anthropic.claude-haiku-4-5-20251001-v1:0",
          displayName: "Haiku",
        },
      ],
    });
    assert.strictEqual(bedrock.active, false);
  });

  it("resolves cc-switch proxy mode (Kimi For Coding) and routes official slugs via family aliases", () => {
    const settingsEnv = {
      ANTHROPIC_BASE_URL: "http://127.0.0.1:15721",
      ANTHROPIC_DEFAULT_FABLE_MODEL: "claude-fable-5",
      ANTHROPIC_DEFAULT_FABLE_MODEL_NAME: "k3.1-pro",
      ANTHROPIC_DEFAULT_FABLE_MODEL_DESCRIPTION: "Kimi For Coding · k3.1-pro",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-5",
      ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: "k3.2-flash",
      ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION: "Kimi For Coding · k3.2-flash",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5",
      ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: "k3.2-flash",
      ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION: "Kimi For Coding · k3.2-flash",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "claude-haiku-5-5",
      ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME: "k3.2-flash",
      ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION: "Kimi For Coding · k3.2-flash · 1M",
    };
    const remapped = resolveClaudeRemappedModels({
      catalog: BUNDLED_CLAUDE_MODEL_CATALOG,
      customApiEndpoint: true,
      settingsEnv,
      settingsModel: "fable",
      reported: [
        {
          value: "default",
          resolvedModel: "claude-opus-5",
          displayName: "Default (recommended)",
          description: "Use the default model (currently Opus 5)",
          supportsEffort: true,
          supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
        },
        {
          value: "opus",
          resolvedModel: "claude-opus-5",
          displayName: "k3.2-flash",
          description: "Kimi For Coding · k3.2-flash",
          supportsEffort: true,
          supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
        },
        {
          value: "fable",
          resolvedModel: "claude-fable-5",
          displayName: "k3.1-pro",
          description: "Kimi For Coding · k3.1-pro",
          supportsEffort: true,
          supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
        },
        {
          value: "sonnet",
          resolvedModel: "claude-sonnet-5",
          displayName: "k3.2-flash",
          description: "Kimi For Coding · k3.2-flash",
          supportsEffort: true,
          supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
        },
        {
          value: "haiku",
          resolvedModel: "claude-haiku-5-5",
          displayName: "k3.2-flash",
          description: "Kimi For Coding · k3.2-flash · 1M",
          supportsEffort: true,
          supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
        },
      ],
    });

    assert.strictEqual(remapped.active, true);
    assert.deepStrictEqual(
      remapped.entries.map((entry) => ({
        slug: entry.model.slug,
        name: entry.model.name,
        shortName: entry.model.shortName,
        subProvider: entry.model.subProvider,
        isDefault: entry.model.isDefault ?? false,
        apiModel: entry.apiModel,
        families: entry.families,
      })),
      [
        {
          slug: "k3.1-pro",
          name: "k3.1-pro",
          shortName: "k3.1-pro",
          subProvider: "Kimi For Coding",
          isDefault: true,
          apiModel: "fable",
          families: ["fable"],
        },
        {
          slug: "k3.2-flash",
          name: "k3.2-flash",
          shortName: "k3.2-flash",
          subProvider: "Kimi For Coding",
          isDefault: false,
          apiModel: "opus",
          families: ["opus", "sonnet"],
        },
        {
          slug: "k3.2-flash[1m]",
          name: "k3.2-flash (1M)",
          shortName: "k3.2-flash (1M)",
          subProvider: "Kimi For Coding",
          isDefault: false,
          apiModel: "haiku",
          families: ["haiku"],
        },
      ],
    );

    const routedCatalog = applyClaudeRemappedModelRoutes(BUNDLED_CLAUDE_MODEL_CATALOG, remapped);
    const instanceId = ProviderInstanceId.make("claudeAgent");
    assert.strictEqual(
      resolveClaudeCatalogApiModelId(routedCatalog, { instanceId, model: "k3.1-pro" }),
      "fable",
    );
    assert.strictEqual(
      resolveClaudeCatalogApiModelId(routedCatalog, { instanceId, model: "k3.2-flash" }),
      "opus",
    );
    assert.strictEqual(
      resolveClaudeCatalogApiModelId(routedCatalog, { instanceId, model: "k3.2-flash[1m]" }),
      "haiku",
    );
    assert.strictEqual(
      resolveClaudeCatalogApiModelId(routedCatalog, { instanceId, model: "claude-fable-5-2" }),
      "fable",
    );
    assert.strictEqual(
      resolveClaudeCatalogApiModelId(routedCatalog, { instanceId, model: "claude-opus-5-6" }),
      "opus",
    );

    const compiledDefault = compileClaudeModelSelection(
      { instanceId, model: "k3.1-pro" },
      routedCatalog,
      { defaultEffortOverride: "medium" },
    );
    assert.strictEqual(compiledDefault.apiModelId, "fable");
    assert.strictEqual(compiledDefault.effort, undefined);
    assert.strictEqual(compiledDefault.pinnedAlias, undefined);

    const compiledHigh = compileClaudeModelSelection(
      { instanceId, model: "k3.1-pro", options: [{ id: "effort", value: "high" }] },
      routedCatalog,
      { defaultEffortOverride: "medium" },
    );
    assert.strictEqual(compiledHigh.effort, "high");
  });

  it("handles cc-switch direct mode for MiniMax, OpenRouter, and collapsed DeepSeek", () => {
    const miniMax = resolveClaudeRemappedModels({
      catalog: BUNDLED_CLAUDE_MODEL_CATALOG,
      customApiEndpoint: true,
      settingsEnv: {
        ANTHROPIC_BASE_URL: "https://api.minimaxi.com/anthropic",
        ANTHROPIC_DEFAULT_FABLE_MODEL: "MiniMax-M4[1m]",
        ANTHROPIC_DEFAULT_OPUS_MODEL: "MiniMax-M4[1m]",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "MiniMax-M4[1m]",
        ANTHROPIC_DEFAULT_HAIKU_MODEL: "MiniMax-M3.1-Flash",
      },
      reported: [
        { value: "default", resolvedModel: "MiniMax-M4[1m]", displayName: "Default" },
        { value: "fable", resolvedModel: "MiniMax-M4[1m]", displayName: "MiniMax-M4" },
        { value: "opus", resolvedModel: "MiniMax-M4[1m]", displayName: "MiniMax-M4" },
        { value: "sonnet", resolvedModel: "MiniMax-M4[1m]", displayName: "MiniMax-M4" },
        { value: "haiku", resolvedModel: "MiniMax-M3.1-Flash", displayName: "MiniMax-M3.1-Flash" },
      ],
    });
    assert.strictEqual(miniMax.active, true);
    assert.deepStrictEqual(
      miniMax.entries.map((entry) => entry.model.slug),
      ["MiniMax-M4", "MiniMax-M3.1-Flash"],
    );

    const openRouter = resolveClaudeRemappedModels({
      catalog: BUNDLED_CLAUDE_MODEL_CATALOG,
      customApiEndpoint: true,
      settingsEnv: {
        ANTHROPIC_BASE_URL: "https://openrouter.ai/api",
        ANTHROPIC_DEFAULT_FABLE_MODEL: "poolside/laguna-s-2.1:free",
        ANTHROPIC_DEFAULT_OPUS_MODEL: "z-ai/glm-5.2:free",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "stealth/ox-alpha",
        ANTHROPIC_DEFAULT_HAIKU_MODEL: "nvidia/nemotron-3-ultra-550b-a55b:free",
        ANTHROPIC_MODEL: "stealth/ox-alpha",
      },
      reported: undefined,
    });
    assert.strictEqual(openRouter.active, true);
    assert.strictEqual(openRouter.entries.length, 4);
    assert.strictEqual(openRouter.entries[0]?.model.slug, "stealth/ox-alpha");
    assert.strictEqual(openRouter.entries[0]?.model.isDefault, true);

    const deepSeek = resolveClaudeRemappedModels({
      catalog: BUNDLED_CLAUDE_MODEL_CATALOG,
      customApiEndpoint: true,
      settingsEnv: {
        ANTHROPIC_BASE_URL: "https://api.deepseek.com/anthropic",
        ANTHROPIC_DEFAULT_FABLE_MODEL: "deepseek-flash[1M]",
        ANTHROPIC_DEFAULT_OPUS_MODEL: "deepseek-flash[1M]",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "deepseek-flash[1M]",
        ANTHROPIC_DEFAULT_HAIKU_MODEL: "deepseek-flash[1M]",
      },
      reported: undefined,
    });
    assert.strictEqual(deepSeek.active, true);
    assert.deepStrictEqual(
      deepSeek.entries.map((entry) => entry.model.slug),
      ["deepseek-flash"],
    );
    assert.deepStrictEqual(deepSeek.entries[0]?.families, ["fable", "opus", "sonnet", "haiku"]);
  });

  it("excludes secrets from model env extraction and hashes them in fingerprints", () => {
    const secret = "sk-super-secret-token-value";
    const extracted = extractClaudeModelEnv({
      ANTHROPIC_BASE_URL: "http://127.0.0.1:15721",
      ANTHROPIC_AUTH_TOKEN: secret,
      ANTHROPIC_API_KEY: "sk-another-secret",
      ANTHROPIC_DEFAULT_FABLE_MODEL_NAME: "k3.1-pro",
      UNRELATED: "ignored",
    });
    assert.deepStrictEqual(extracted, {
      ANTHROPIC_BASE_URL: "http://127.0.0.1:15721",
      ANTHROPIC_DEFAULT_FABLE_MODEL_NAME: "k3.1-pro",
    });

    const base = {
      model: "fable",
      theme: "dark",
      env: {
        ANTHROPIC_BASE_URL: "http://127.0.0.1:15721",
        ANTHROPIC_AUTH_TOKEN: secret,
        ANTHROPIC_DEFAULT_FABLE_MODEL_NAME: "k3.1-pro",
      },
    };
    const fpBase = claudeSettingsEndpointFingerprint(base);
    assert.strictEqual(fpBase.includes(secret), false);
    assert.strictEqual(claudeSettingsEndpointFingerprint({ ...base, theme: "light" }), fpBase);
    assert.notStrictEqual(
      claudeSettingsEndpointFingerprint({
        ...base,
        env: { ...base.env, ANTHROPIC_BASE_URL: "https://api.minimaxi.com/anthropic" },
      }),
      fpBase,
    );
    assert.notStrictEqual(
      claudeSettingsEndpointFingerprint({
        ...base,
        env: { ...base.env, ANTHROPIC_AUTH_TOKEN: "sk-different-secret" },
      }),
      fpBase,
    );
    assert.notStrictEqual(
      claudeSettingsEndpointFingerprint({
        ...base,
        env: { ...base.env, ANTHROPIC_DEFAULT_FABLE_MODEL_NAME: "MiniMax-M4" },
      }),
      fpBase,
    );
    assert.notStrictEqual(claudeSettingsEndpointFingerprint({ ...base, model: "opus" }), fpBase);

    const envFp1 = claudeEnvSourcesEndpointFingerprint(
      [{ ANTHROPIC_BASE_URL: "http://127.0.0.1:15721", ANTHROPIC_AUTH_TOKEN: secret }],
      ['{"model":"fable"}'],
    );
    const envFp2 = claudeEnvSourcesEndpointFingerprint(
      [{ ANTHROPIC_BASE_URL: "https://api.minimaxi.com/anthropic", ANTHROPIC_AUTH_TOKEN: secret }],
      ['{"model":"fable"}'],
    );
    assert.strictEqual(envFp1.includes(secret), false);
    assert.notStrictEqual(envFp1, envFp2);
  });
});
