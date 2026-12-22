import type { TimelineMinimapItem } from "~/components/chat/timelineMinimapItems";

export const LUNA_CHAT_HISTORY_MIN_ITEMS = 3;
const LUNA_CHAT_HISTORY_JUMP_BACK_MIN_DELTA_PX = 80;
const MAX_SNIPPET_LENGTH = 84;

export interface LunaPromptAnchor {
  readonly id: string;
  readonly rowIndex: number;
  readonly turnIndex: number;
  readonly snippet: string;
  readonly item: TimelineMinimapItem;
}

function normalizePromptSnippet(text: string | null): string {
  const collapsed = (text ?? "").replaceAll(/\s+/g, " ").trim();
  if (!collapsed) return "（仅附件消息）";
  if (collapsed.length <= MAX_SNIPPET_LENGTH) return collapsed;
  return `${collapsed.slice(0, MAX_SNIPPET_LENGTH - 1).trimEnd()}…`;
}

export function extractPromptAnchors(
  items: ReadonlyArray<TimelineMinimapItem>,
): ReadonlyArray<LunaPromptAnchor> {
  return items.map((item, index) => ({
    id: item.id,
    rowIndex: item.rowIndex,
    turnIndex: index + 1,
    snippet: normalizePromptSnippet(item.userText),
    item,
  }));
}

export function filterPromptAnchors(
  anchors: ReadonlyArray<LunaPromptAnchor>,
  query: string,
): ReadonlyArray<LunaPromptAnchor> {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return anchors;
  return anchors.filter((anchor) => {
    const label = `#${anchor.turnIndex} ${anchor.snippet}`.toLowerCase();
    return label.includes(normalized);
  });
}

export function clampAnchorIndex(index: number, length: number): number {
  if (length <= 0) return -1;
  if (index < 0) return 0;
  if (index >= length) return length - 1;
  return index;
}

export function shouldShowJumpBack(savedTop: number | null, currentTop: number): boolean {
  if (savedTop === null || !Number.isFinite(savedTop) || !Number.isFinite(currentTop)) {
    return false;
  }
  return Math.abs(currentTop - savedTop) >= LUNA_CHAT_HISTORY_JUMP_BACK_MIN_DELTA_PX;
}
