import "~/index.css";

import {
  DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG,
  type LunaCheckpointCleanupUpdateInput,
} from "@t3tools/contracts/lunaCheckpointCleanup";
import { describe, expect, it } from "vite-plus/test";
import { render } from "../../test/render";
import { LunaCheckpointCleanupCardView } from "./LunaCheckpointCleanupCard";

describe("LunaCheckpointCleanupCard", () => {
  it("shows defaults, supports disabling strategies, editing values, running now, and renders lastRun stats", async () => {
    const saves: LunaCheckpointCleanupUpdateInput[] = [];
    let runs = 0;

    await using screen = await render(
      <LunaCheckpointCleanupCardView
        config={DEFAULT_LUNA_CHECKPOINT_CLEANUP_CONFIG}
        lastRun={{
          finishedAt: "2026-12-30T12:00:00.000Z",
          removedRefs: 15,
          removedBySettledExpiry: 10,
          removedByScopeLimit: 5,
          updatedCheckpoints: 12,
          scannedRepositories: 2,
        }}
        canUpdate
        canRunNow
        isPending={false}
        saving={false}
        running={false}
        feedback={null}
        onSave={(input) => saves.push(input)}
        onRunNow={() => {
          runs += 1;
        }}
      />,
    );

    await expect.element(screen.getByText("Git 快照 Ref 自动回收")).toBeVisible();
    await expect
      .element(
        screen.getByText(
          "已移除 15 个 ref（沉淀过期 10 / 超出上限 5）· 更新记录 12 条 · 扫描仓库 2 个",
        ),
      )
      .toBeVisible();

    const daysInput = screen.getByLabelText("已沉淀或归档线程快照保留天数");
    const maxRefsInput = screen.getByLabelText("单个作用域最大快照数量");
    await expect.element(daysInput).toHaveValue(14);
    await expect.element(maxRefsInput).toHaveValue(20);

    await screen.getByRole("button", { name: "立即清理" }).click();
    expect(runs).toBe(1);

    await daysInput.fill("30");
    await maxRefsInput.fill("40");
    await screen.getByRole("button", { name: "保存策略" }).click();
    expect(saves[0]).toEqual({ settledAfterDays: 30, maxRefsPerScope: 40 });

    await screen.getByLabelText("回收已沉淀 / 归档线程的历史快照").click();
    await screen.getByRole("button", { name: "保存策略" }).click();
    expect(saves[1]).toEqual({ settledAfterDays: null, maxRefsPerScope: 20 });
  });
});
