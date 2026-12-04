import "~/index.css";

import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render } from "../../test/render";
import {
  LunaComposerSendCard,
  SEND_CARD_CLOSE_GRACE_MS,
  SEND_CARD_OPEN_DELAY_MS,
} from "./LunaComposerSendCard";

it("opens after 300ms mouse hover, stays open during 120ms close grace, and dispatches chosen mode", async () => {
  const onSubmitWithMode = vi.fn();
  const onInterrupt = vi.fn();
  const onPrimaryClick = vi.fn();

  await using screen = await render(
    <div style={{ padding: "240px 40px 40px", display: "flex", justifyContent: "flex-end" }}>
      <LunaComposerSendCard
        disabled={false}
        isRunning
        canSteer
        canInterrupt
        followUpBehavior="steer"
        hasSendableContent
        isMac
        onSubmitWithMode={onSubmitWithMode}
        onInterrupt={onInterrupt}
      >
        <button type="button" onClick={onPrimaryClick}>
          Send
        </button>
      </LunaComposerSendCard>
    </div>,
  );

  using _timers = fakeTimers();
  const sendBtn = screen.getByRole("button", { name: "Send" }).element() as HTMLButtonElement;
  const triggerSpan = sendBtn.parentElement!;

  // Immediate click still works normally before hover delay elapses.
  await act(() => sendBtn.click());
  expect(onPrimaryClick).toHaveBeenCalledTimes(1);

  await act(() => {
    triggerSpan.dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }),
    );
  });
  await act(() => vi.advanceTimersByTime(SEND_CARD_OPEN_DELAY_MS - 1));
  expect(screen.container.querySelector('[data-luna-send-card="true"]')).toBeNull();

  await act(() => vi.advanceTimersByTime(1));
  const card = screen.container.querySelector('[data-luna-send-card="true"]');
  expect(card).not.toBeNull();

  // Moving pointer from trigger to card keeps card open during 120ms grace window.
  await act(() => {
    triggerSpan.dispatchEvent(
      new PointerEvent("pointerout", {
        bubbles: true,
        pointerType: "mouse",
        relatedTarget: document.body,
      }),
    );
  });
  await act(() => vi.advanceTimersByTime(SEND_CARD_CLOSE_GRACE_MS - 20));
  await act(() => {
    card!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
  });
  await act(() => vi.advanceTimersByTime(200));
  expect(screen.container.querySelector('[data-luna-send-card="true"]')).not.toBeNull();

  // Clicking "restart" dispatches restart mode and closes the card.
  const restartBtn = screen.container.querySelector(
    '[data-luna-send-option="restart"]',
  ) as HTMLButtonElement;
  await act(() => restartBtn.click());
  expect(onSubmitWithMode).toHaveBeenCalledWith("restart");
  expect(screen.container.querySelector('[data-luna-send-card="true"]')).toBeNull();
});

it("dispatches onSendToNewThread when send-new-thread option is clicked", async () => {
  const onSendToNewThread = vi.fn();
  await using screen = await render(
    <div style={{ padding: "240px 40px 40px", display: "flex", justifyContent: "flex-end" }}>
      <LunaComposerSendCard
        disabled={false}
        isRunning={false}
        canSteer
        canInterrupt={false}
        followUpBehavior="steer"
        hasSendableContent
        isMac
        canSendToNewThread
        onSubmitWithMode={vi.fn()}
        onInterrupt={vi.fn()}
        onSendToNewThread={onSendToNewThread}
      >
        <button type="button">Send</button>
      </LunaComposerSendCard>
    </div>,
  );

  using _timers = fakeTimers();
  const sendBtn = screen.getByRole("button", { name: "Send" }).element() as HTMLButtonElement;
  const triggerSpan = sendBtn.parentElement!;
  await act(() => {
    triggerSpan.dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }),
    );
  });
  await act(() => vi.advanceTimersByTime(SEND_CARD_OPEN_DELAY_MS));

  const newThreadBtn = screen.container.querySelector(
    '[data-luna-send-option="send-new-thread"]',
  ) as HTMLButtonElement | null;
  expect(newThreadBtn).not.toBeNull();
  await act(() => newThreadBtn!.click());
  expect(onSendToNewThread).toHaveBeenCalledTimes(1);
  expect(screen.container.querySelector('[data-luna-send-card="true"]')).toBeNull();
});
