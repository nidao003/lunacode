import "~/index.css";

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_LUNA_AUTO_COMPACTION_CONFIG,
  getLunaAutoCompactionDriverOverride,
  type LunaAutoCompactionConfig,
} from "@t3tools/contracts/lunaAutoCompaction";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";

const testState = vi.hoisted(() => ({
  savedConfigs: [] as Array<LunaAutoCompactionConfig>,
  currentConfig: null as LunaAutoCompactionConfig | null,
}));

vi.mock(import("~/state/environments"), async (original) => {
  const actual = await original();
  const envId = EnvironmentId.make("env-1");
  return {
    ...actual,
    usePrimaryEnvironmentId: () => envId,
  };
});

vi.mock(import("~/state/query"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useEnvironmentQuery: (() => ({
      data: {
        config: testState.currentConfig ?? DEFAULT_LUNA_AUTO_COMPACTION_CONFIG,
        threadState: null,
      },
      isLoading: false,
      error: null,
    })) as never,
  };
});

vi.mock(import("~/state/use-atom-command"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAtomCommand: (() =>
      async (payload: { readonly input: { readonly config: LunaAutoCompactionConfig } }) => {
        testState.currentConfig = payload.input.config;
        testState.savedConfigs.push(payload.input.config);
        return { _tag: "Success" as const };
      }) as never,
  };
});

vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const providersAtom = Atom.make([
    {
      instanceId: ProviderInstanceId.make("claude-main"),
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-12-06T00:00:00.000Z",
      models: [],
      slashCommands: [{ name: "compact", description: "" }],
      skills: [],
    },
    {
      instanceId: ProviderInstanceId.make("codex-main"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-12-06T00:00:00.000Z",
      models: [],
      slashCommands: [{ name: "compact", description: "" }],
      skills: [],
    },
  ]);

  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => providersAtom) as never,
      lunaAutoCompaction: (() =>
        Atom.make(
          AsyncResult.success({
            config: testState.currentConfig ?? DEFAULT_LUNA_AUTO_COMPACTION_CONFIG,
            threadState: null,
          }),
        )) as never,
    },
  };
});

import { LunaAutoCompactionSettingsCard } from "./LunaAutoCompactionSettingsCard";

describe("LunaAutoCompactionSettingsCard", () => {
  it("allows configuring per-CLI overrides independently of global enabled state and resetting back", async () => {
    testState.savedConfigs = [];
    testState.currentConfig = DEFAULT_LUNA_AUTO_COMPACTION_CONFIG;
    await using screen = await render(<LunaAutoCompactionSettingsCard />);

    await expect.element(screen.getByText("Claude", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Codex", { exact: true })).toBeVisible();

    const configureButtons = screen.getByRole("button", { name: "单独配置", exact: true }).all();
    expect(configureButtons).toHaveLength(2);
    // Second CLI entry is Codex (Claude is ordered first).
    await configureButtons[1]!.click();

    const codexEnableCheckbox = screen.getByLabelText("为 Codex 启用 Turn 边界自动压缩");
    await expect.element(codexEnableCheckbox).toBeVisible();
    await codexEnableCheckbox.click();

    expect(testState.savedConfigs).toHaveLength(1);
    const saved = testState.savedConfigs[0]!;
    expect(saved.enabled).toBe(false);
    expect(getLunaAutoCompactionDriverOverride(saved, "codex")?.enabled).toBe(true);
    expect(getLunaAutoCompactionDriverOverride(saved, "claudeAgent")).toBeNull();

    await screen.getByRole("button", { name: "恢复跟随全局", exact: true }).click();
    expect(testState.savedConfigs).toHaveLength(2);
    expect(testState.savedConfigs[1]!.driverOverrides).toBeUndefined();
  });
});
