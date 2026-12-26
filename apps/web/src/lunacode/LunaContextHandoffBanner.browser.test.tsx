import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { describe, expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";

import { ComposerBannerStack } from "~/components/chat/ComposerBannerStack";
import { buildLunaHandoffBannerItem } from "./LunaContextHandoffBanner";
import { LunaContextFooterBar } from "./LunaContextFooterBar";
import type { LunaContextHealthAdvisory, LunaContextTelemetry } from "./contextTelemetry";

const BASE_TELEMETRY: LunaContextTelemetry = {
  model: "gpt-5.4",
  usedTokens: 180_000,
  maxTokens: 200_000,
  usedPercent: 90,
  remainingTokens: 20_000,
  autoCompactThreshold: null,
  promptCacheExpiresAtMs: null,
  promptCacheTtlMs: null,
  latestCall: {
    cachedTokens: 140_000,
    totalInputTokens: 180_000,
    hitRatePercent: 77.78,
  },
  sessionTotals: {
    totalInputTokens: 320_000,
    totalCachedTokens: 250_000,
    totalOutputTokens: 12_000,
    totalReasoningTokens: 2_000,
    completedTurnCount: 4,
    hitRatePercent: 78.125,
  },
  estimatedApiCost: {
    known: true,
    label: "GPT-5 / Codex",
    inputPerM: 2.5,
    cachedInputPerM: 0.25,
    outputPerM: 15,
    minUsd: 0.3,
    maxUsd: 0.4,
  },
  compactionSavings: {
    count: 2,
    lastSavedTokens: 80_000,
    totalSavedTokens: 150_000,
  },
  compactionEventsCount: 2,
  recentTurns: [],
  speedByRunId: new Map(),
  compositionBreakdown: [],
};

const ADVISORY: LunaContextHealthAdvisory = {
  level: "urgent",
  reason: "repeated_compaction",
  compactionCount: 2,
  title: "当前会话已压缩 2 次，推理智商可能开始衰减",
  description: "建议一键带确定性摘要开新窗口继续。",
};

describe("LunaContextHandoffBanner & LunaContextFooterBar", () => {
  it("renders handoff advisory banner and triggers 1-click handoff & fuse reset", async () => {
    const onOneClickHandoff = vi.fn();
    const onResetFuse = vi.fn();
    const onDismiss = vi.fn();

    const item = buildLunaHandoffBannerItem({
      advisory: ADVISORY,
      fuseTripped: true,
      onOneClickHandoff,
      onResetFuse,
      onDismiss,
    });
    expect(item).not.toBeNull();

    await using screen = await render(<ComposerBannerStack items={item ? [item] : []} />);

    await expect.element(screen.getByText(ADVISORY.title)).toBeVisible();
    await screen.getByRole("button", { name: "一键带摘要开新窗", exact: true }).click();
    expect(onOneClickHandoff).toHaveBeenCalledTimes(1);

    await screen.getByRole("button", { name: "解除熔断", exact: true }).click();
    expect(onResetFuse).toHaveBeenCalledTimes(1);
  });

  it("renders 1-click new window button in footer bar and skips preview modal", async () => {
    const onBuildHandoff = vi.fn(() => ({
      markdown: "# 会话交接摘要\n- 原始目标：test",
      charCount: 24,
      estimatedTokens: 7,
      stats: { filesCount: 1, completedSteps: 0, pendingSteps: 1 },
    }));
    const onOpenHandoffThread = vi.fn();

    await using screen = await render(
      <LunaContextFooterBar
        telemetry={BASE_TELEMETRY}
        canCompact
        providerDriver={ProviderDriverKind.make("codex")}
        healthAdvisory={ADVISORY}
        onCompactContext={vi.fn()}
        onBuildHandoff={onBuildHandoff}
        onOpenHandoffThread={onOpenHandoffThread}
      />,
    );

    await screen.getByRole("button", { name: "一键新窗", exact: true }).click();
    expect(onBuildHandoff).toHaveBeenCalledTimes(1);
    expect(onOpenHandoffThread).toHaveBeenCalledWith("# 会话交接摘要\n- 原始目标：test");
  });
});
