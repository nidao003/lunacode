import { describe, expect, it } from "vite-plus/test";
import type { TimelineMinimapItem } from "~/components/chat/timelineMinimapItems";
import {
  clampAnchorIndex,
  extractPromptAnchors,
  filterPromptAnchors,
  shouldShowJumpBack,
} from "./lunaChatHistoryRail.logic";

function makeItem(index: number, userText: string | null): TimelineMinimapItem {
  return {
    id: `msg-${index}`,
    rowIndex: index * 2,
    userText,
    assistantText: null,
  };
}

describe("lunaChatHistoryRail.logic", () => {
  it("normalizes whitespace, truncates long prompts, and labels attachment-only items", () => {
    const anchors = extractPromptAnchors([
      makeItem(0, "  修复\n登录   重试问题  "),
      makeItem(1, ""),
      makeItem(2, "a".repeat(120)),
    ]);

    expect(anchors.map((a) => [a.turnIndex, a.rowIndex, a.snippet])).toEqual([
      [1, 0, "修复 登录 重试问题"],
      [2, 2, "（仅附件消息）"],
      [3, 4, `${"a".repeat(83)}…`],
    ]);
  });

  it("filters anchors by case-insensitive substring and turn index", () => {
    const anchors = extractPromptAnchors([
      makeItem(0, "Fix OAuth callback"),
      makeItem(1, "Add dark mode toggle"),
      makeItem(2, "Refactor sidebar layout"),
    ]);

    expect(filterPromptAnchors(anchors, "").map((a) => a.turnIndex)).toEqual([1, 2, 3]);
    expect(filterPromptAnchors(anchors, "oauth").map((a) => a.turnIndex)).toEqual([1]);
    expect(filterPromptAnchors(anchors, "#3").map((a) => a.turnIndex)).toEqual([3]);
    expect(filterPromptAnchors(anchors, "nonexistent")).toEqual([]);
  });

  it("clamps active index safely and guards jump-back delta threshold", () => {
    expect(clampAnchorIndex(0, 0)).toBe(-1);
    expect(clampAnchorIndex(-2, 4)).toBe(0);
    expect(clampAnchorIndex(9, 4)).toBe(3);
    expect(clampAnchorIndex(2, 4)).toBe(2);

    expect(shouldShowJumpBack(null, 300)).toBe(false);
    expect(shouldShowJumpBack(300, 340)).toBe(false);
    expect(shouldShowJumpBack(300, 210)).toBe(true);
    expect(shouldShowJumpBack(100, 200)).toBe(true);
  });
});
