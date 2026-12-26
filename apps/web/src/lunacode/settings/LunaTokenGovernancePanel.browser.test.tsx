import "~/index.css";

import {
  DEFAULT_LUNA_TOKEN_POLICY_SETTINGS,
  type LunaTokenPolicyUpdateInput,
} from "@t3tools/contracts/lunaTokenPolicy";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { LunaTokenGovernancePanelView } from "./LunaTokenGovernancePanel";

const TEST_PROVIDERS: ReadonlyArray<ServerProvider> = [
  {
    instanceId: ProviderInstanceId.make("claude-main"),
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-06T00:00:00.000Z",
    models: [
      {
        slug: "claude-haiku-4-5",
        name: "Claude Haiku 4.5",
        isCustom: false,
        supportsTextGeneration: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  },
  {
    instanceId: ProviderInstanceId.make("http-fast-gen"),
    driver: ProviderDriverKind.make("openai"),
    displayName: "OpenRouter HTTP",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "unknown" },
    checkedAt: "2026-12-06T00:00:00.000Z",
    models: [
      {
        slug: "gpt-4.1-mini",
        name: "gpt-4.1-mini",
        isCustom: false,
        supportsTextGeneration: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  },
];

describe("LunaTokenGovernancePanel", () => {
  it("displays presets, quota/session warnings, text generator models, customized badge, and dispatches updates", async () => {
    const updates: Array<LunaTokenPolicyUpdateInput> = [];
    await using screen = await render(
      <LunaTokenGovernancePanelView
        effective={{
          ...DEFAULT_LUNA_TOKEN_POLICY_SETTINGS,
          promptSuggestionsEnabled: true,
        }}
        providers={TEST_PROVIDERS}
        isPending={false}
        saving={false}
        feedback={null}
        showOperationOverrides
        onUpdate={(input) => {
          updates.push(input);
        }}
      />,
    );

    await expect.element(screen.getByText("Token 成本治理中心")).toBeVisible();
    await expect.element(screen.getByText("已微调")).toBeVisible();
    await expect.element(screen.getByText("计入额度")).toBeVisible();
    await expect.element(screen.getByText("下次会话启动生效，保护前缀缓存").first()).toBeVisible();

    await screen.getByRole("button", { name: /均衡模式/ }).click();
    expect(updates).toEqual([{ applyPreset: "balanced" }]);

    const namingSelect = screen.getByLabelText("线程 / 分支命名模型覆盖");
    await expect.element(namingSelect).toBeVisible();
    expect(namingSelect.element().textContent).toContain("OpenRouter HTTP / gpt-4.1-mini");
    await namingSelect.selectOptions(
      JSON.stringify({ instanceId: "http-fast-gen", model: "gpt-4.1-mini" }),
    );
    expect(updates[1]).toEqual({
      operationModelOverrides: {
        naming: {
          instanceId: ProviderInstanceId.make("http-fast-gen"),
          model: "gpt-4.1-mini",
        },
      },
    });
  });
});
