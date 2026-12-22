import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import type { TimelineMinimapItem } from "~/components/chat/timelineMinimapItems";
import { LunaChatHistoryNavigator } from "./LunaChatHistoryNavigator";

const SAMPLE_ITEMS: ReadonlyArray<TimelineMinimapItem> = [
  { id: "m1", rowIndex: 0, userText: "Fix OAuth callback redirect", assistantText: null },
  { id: "m2", rowIndex: 4, userText: "Update iOS bundle identifier", assistantText: null },
  { id: "m3", rowIndex: 8, userText: "Add storage stats card", assistantText: null },
];

it("hides when fewer than 3 prompts exist and jumps via search and keyboard", async () => {
  const onSelect = vi.fn();
  const scrollNode = document.createElement("div");
  Object.defineProperty(scrollNode, "scrollTop", { value: 400, writable: true });
  scrollNode.scrollTo = vi.fn();

  await using emptyScreen = await render(
    <LunaChatHistoryNavigator
      items={SAMPLE_ITEMS.slice(0, 2)}
      scrollNode={scrollNode}
      onSelect={onSelect}
    />,
  );
  await expect.element(page.getByTestId("luna-chat-history-navigator")).not.toBeInTheDocument();
  await emptyScreen[Symbol.asyncDispose]();

  await using _screen = await render(
    <LunaChatHistoryNavigator items={SAMPLE_ITEMS} scrollNode={scrollNode} onSelect={onSelect} />,
  );
  await userEvent.click(page.getByRole("button", { name: "历史提问导航" }));
  const input = page.getByRole("textbox", { name: "搜索历史提问" });
  await expect.element(input).toBeVisible();
  await userEvent.fill(input, "oauth");
  await userEvent.keyboard("{Enter}");

  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onSelect).toHaveBeenCalledWith(SAMPLE_ITEMS[0]);
});
