import { useEffect, useState } from "react";
import { ArrowDownLeftIcon, ListFilterIcon } from "lucide-react";
import type { TimelineMinimapItem } from "~/components/chat/timelineMinimapItems";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import {
  LUNA_CHAT_HISTORY_MIN_ITEMS,
  clampAnchorIndex,
  extractPromptAnchors,
  filterPromptAnchors,
  shouldShowJumpBack,
  type LunaPromptAnchor,
} from "./lunaChatHistoryRail.logic";

interface LunaChatHistoryNavigatorProps {
  readonly items: ReadonlyArray<TimelineMinimapItem>;
  readonly scrollNode: HTMLElement | null;
  readonly onSelect: (item: TimelineMinimapItem) => void;
}

export function LunaChatHistoryNavigator({
  items,
  scrollNode,
  onSelect,
}: LunaChatHistoryNavigatorProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [savedScrollTop, setSavedScrollTop] = useState<number | null>(null);
  const [currentScrollTop, setCurrentScrollTop] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks the external scroll container position to show or clear jump-back
  useEffect(() => {
    if (!scrollNode || savedScrollTop === null) return;
    const syncScroll = () => setCurrentScrollTop(scrollNode.scrollTop);
    syncScroll();
    scrollNode.addEventListener("scroll", syncScroll, { passive: true });
    return () => scrollNode.removeEventListener("scroll", syncScroll);
  }, [scrollNode, savedScrollTop]);

  if (items.length < LUNA_CHAT_HISTORY_MIN_ITEMS) {
    return null;
  }

  const anchors = extractPromptAnchors(items);
  const filtered = filterPromptAnchors(anchors, query);
  const resolvedActiveIndex = clampAnchorIndex(activeIndex, filtered.length);
  const showJumpBack = shouldShowJumpBack(savedScrollTop, currentScrollTop);

  const jumpToAnchor = (anchor: LunaPromptAnchor) => {
    if (scrollNode) {
      const originTop = savedScrollTop ?? scrollNode.scrollTop;
      setSavedScrollTop(originTop);
      setCurrentScrollTop(scrollNode.scrollTop);
    }
    onSelect(anchor.item);
    setOpen(false);
    setQuery("");
    setActiveIndex(0);
  };

  const handleJumpBack = () => {
    if (!scrollNode || savedScrollTop === null) return;
    const targetTop = savedScrollTop;
    setSavedScrollTop(null);
    scrollNode.scrollTo({
      top: targetTop,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
  };

  return (
    <div
      data-testid="luna-chat-history-navigator"
      className="pointer-events-none absolute right-3 bottom-3 z-20 flex items-center gap-1.5"
    >
      {showJumpBack ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="pointer-events-auto"
          onClick={handleJumpBack}
        >
          <ArrowDownLeftIcon aria-hidden className="size-3.5" />
          <span>返回原位</span>
        </Button>
      ) : null}

      <Popover
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) {
            setQuery("");
            setActiveIndex(0);
          }
        }}
      >
        <PopoverTrigger
          render={
            <Button
              type="button"
              size="xs"
              variant="outline"
              aria-label="历史提问导航"
              className="pointer-events-auto"
            />
          }
        >
          <ListFilterIcon aria-hidden className="size-3.5" />
          <span className="tabular-nums">{anchors.length}</span>
        </PopoverTrigger>
        <PopoverPopup
          side="top"
          align="end"
          width="md"
          padding="compact"
          className="max-w-[calc(100vw-2rem)]"
        >
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-medium text-foreground">
              <span>历史提问导航</span>
              <span className="text-2xs font-normal text-muted-foreground tabular-nums">
                {filtered.length} / {anchors.length}
              </span>
            </div>
            <Input
              autoFocus
              size="sm"
              placeholder="搜索提问关键词或 #编号…"
              aria-label="搜索历史提问"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setActiveIndex((prev) => clampAnchorIndex(prev + 1, filtered.length));
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setActiveIndex((prev) => clampAnchorIndex(prev - 1, filtered.length));
                } else if (event.key === "Enter") {
                  const target =
                    resolvedActiveIndex >= 0 ? filtered[resolvedActiveIndex] : undefined;
                  if (target) {
                    event.preventDefault();
                    jumpToAnchor(target);
                  }
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setOpen(false);
                }
              }}
            />
            <div className="max-h-64 space-y-0.5 overflow-y-auto pr-0.5">
              {filtered.length === 0 ? (
                <p className="py-4 text-center text-xs text-muted-foreground">未找到匹配的提问</p>
              ) : (
                filtered.map((anchor, index) => {
                  const isActive = index === resolvedActiveIndex;
                  return (
                    <button
                      key={anchor.id}
                      type="button"
                      data-active={isActive ? "true" : "false"}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => jumpToAnchor(anchor)}
                      className={
                        isActive
                          ? "flex w-full cursor-pointer items-start gap-2 rounded-md bg-accent px-2 py-1.5 text-left text-xs text-accent-foreground"
                          : "flex w-full cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground hover:bg-muted/70"
                      }
                    >
                      <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                        #{anchor.turnIndex}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{anchor.snippet}</span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
