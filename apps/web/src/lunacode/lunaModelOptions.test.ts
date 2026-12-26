import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS, DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { mergeEnvironmentSettings } from "~/hooks/useSettings";
import { formatLunaModelDisplayLabel, resolveLunaProviderModels } from "./lunaModelOptions";

function makeOpenCodeProvider(): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("opencode"),
    driver: ProviderDriverKind.make("opencode"),
    displayName: "OpenCode",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-06T00:00:00.000Z",
    models: [
      {
        slug: "opencode/big-pickle",
        name: "Big Pickle",
        subProvider: "OpenCode Zen",
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
      {
        slug: "openrouter/deepseek/deepseek-v4-pro",
        name: "DeepSeek V4 Pro",
        subProvider: "OpenRouter",
        isCustom: false,
        capabilities: null,
      },
      {
        slug: "deepseek/deepseek-v4-pro",
        name: "DeepSeek V4 Pro",
        subProvider: "DeepSeek",
        isCustom: false,
        capabilities: null,
      },
      {
        slug: "zenmux/glm-5.2",
        name: "GLM-5.2",
        subProvider: "ZenMux",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  };
}

describe("resolveLunaProviderModels", () => {
  it("filters out disabled (hiddenModels) and preserves sub-provider grouping & labels", () => {
    const provider = makeOpenCodeProvider();
    const settings = mergeEnvironmentSettings(DEFAULT_SERVER_SETTINGS, {
      ...DEFAULT_CLIENT_SETTINGS,
      providerModelPreferences: {
        [ProviderInstanceId.make("opencode")]: {
          hiddenModels: ["opencode/big-pickle", "zenmux/glm-5.2"],
          modelOrder: [],
        },
      },
    });

    const resolved = resolveLunaProviderModels({ provider, settings });
    expect(resolved.hasSubProviders).toBe(true);
    expect(resolved.models.map((m) => m.slug)).toEqual([
      "openrouter/deepseek/deepseek-v4-pro",
      "deepseek/deepseek-v4-pro",
    ]);
    expect(resolved.groups.map((g) => g.label)).toEqual(["OpenRouter", "DeepSeek"]);
    expect(resolved.models.map(formatLunaModelDisplayLabel)).toEqual([
      "DeepSeek V4 Pro · OpenRouter",
      "DeepSeek V4 Pro · DeepSeek",
    ]);
    expect(resolved.defaultModelSlug).toBe("openrouter/deepseek/deepseek-v4-pro");
  });

  it("retains an already-selected hidden model with explicit label so saved drafts stay intact", () => {
    const provider = makeOpenCodeProvider();
    const settings = mergeEnvironmentSettings(DEFAULT_SERVER_SETTINGS, {
      ...DEFAULT_CLIENT_SETTINGS,
      providerModelPreferences: {
        [ProviderInstanceId.make("opencode")]: {
          hiddenModels: ["zenmux/glm-5.2"],
          modelOrder: [],
        },
      },
    });

    const resolved = resolveLunaProviderModels({
      provider,
      settings,
      selectedModelSlug: "zenmux/glm-5.2",
    });
    const fallback = resolved.models.find((m) => m.slug === "zenmux/glm-5.2");
    expect(fallback?.isHiddenSelected).toBe(true);
    expect(formatLunaModelDisplayLabel(fallback!)).toBe("GLM-5.2 · ZenMux（未开启）");
  });
});
