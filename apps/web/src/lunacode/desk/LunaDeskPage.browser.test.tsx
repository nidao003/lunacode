import "~/index.css";

import { describe, expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";

import { LunaAgentTakeoverPanel } from "./LunaAgentTakeoverPanel";
import { LunaDeskMobileStage } from "./LunaDeskMobileStage";
import type { DeskDeviceSummary } from "./deskApi";

const mockDevice: DeskDeviceSummary = {
  environmentId: "env-mac-1",
  label: "Taiwan Mac",
  online: true,
  deskEnabled: true,
  preauthorized: false,
  helperVersion: "0.1.0",
  protocolVersion: "desk/1",
  permScreen: true,
  permAccessibility: true,
  state: "live",
  reasonCode: null,
  notificationsMuted: false,
  mutedApps: [],
  displays: [{ id: "1", name: "主显示器", width: 1440, height: 900, scale: 2, isPrimary: true }],
  windows: [
    {
      windowId: "w-1",
      appId: "antigravity",
      appName: "Antigravity",
      windowTitle: "lunacode - Build",
      state: "awaiting-approval",
      confidence: "strong",
      reason: "检测到审批按钮",
      isMinimized: false,
      updatedAt: 1_700_000_000_000,
    },
  ],
  activeSessionCount: 1,
  lastHeartbeatAt: 1_700_000_000_000,
};

describe("LunaAgentTakeoverPanel", () => {
  it("renders approval card with no auto-approve toggle, real file transfer hook, thumbnail wall, and action feedback", async () => {
    const onSendControl = vi.fn(() => true);
    const onSendFile = vi.fn(async () => true);
    const onSetThumbnailsSubscribed = vi.fn();
    const onSelectWindow = vi.fn();
    await using screen = await render(
      <LunaAgentTakeoverPanel
        device={mockDevice}
        sessionId="sess-1"
        selectedWindowId="w-1"
        fileTransfer={{
          transferId: "tx-1",
          fileName: "shot.png",
          status: "completed",
          receivedChunks: 2,
          totalChunks: 2,
          sha256Verified: true,
          message: "图片已粘贴进目标窗口输入框",
        }}
        lastActionResult={{
          type: "agent.action_result",
          windowId: "w-1",
          action: "approval",
          decision: "approve",
          method: "ax-press",
          ok: true,
          verified: true,
          postState: "running",
          message: "状态回读确认：窗口已脱离待审批",
        }}
        windowThumbnails={{
          "w-1": {
            type: "window.thumbnail",
            windowId: "w-1",
            appId: "antigravity",
            appName: "Antigravity",
            width: 320,
            height: 200,
            mimeType: "image/jpeg",
            base64: "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//",
            capturedAt: 1_700_000_000_000,
          },
        }}
        onSetThumbnailsSubscribed={onSetThumbnailsSubscribed}
        onSelectWindow={onSelectWindow}
        onSendControl={onSendControl}
        onSendFile={onSendFile}
        onCancelFileTransfer={() => undefined}
        onDeviceUpdated={() => undefined}
      />,
    );

    const text = screen.container.textContent ?? "";
    expect(text).toContain("Antigravity · 待本人审批");
    expect(text).toContain("无自动批准路径");
    expect(text).not.toContain("自动批准开关");
    expect(text).toContain("已完成 ✓");
    expect(text).toContain("AX 按钮直点");
    expect(text).toContain("已回读确认");

    // Thumbnail wall subscribes on mount, renders JPEG preview, selects window, and unsubscribes on list toggle.
    expect(onSetThumbnailsSubscribed).toHaveBeenCalledWith(true);
    const thumbImg = screen.container.querySelector(
      '[data-luna-thumb-wall="true"] img',
    ) as HTMLImageElement | null;
    expect(thumbImg).not.toBeNull();
    expect(thumbImg?.getAttribute("src")).toContain("data:image/jpeg;base64,");
    const thumbCard = screen.container.querySelector(
      '[data-luna-thumb-card="w-1"]',
    ) as HTMLButtonElement;
    thumbCard.click();
    expect(onSelectWindow).toHaveBeenCalledWith(mockDevice.windows[0]);

    await screen.getByRole("button", { name: "列表" }).click();
    expect(onSetThumbnailsSubscribed).toHaveBeenLastCalledWith(false);

    await screen.getByRole("button", { name: "批准" }).click();
    expect(onSendControl).toHaveBeenCalledWith({
      type: "agent.approval",
      windowId: "w-1",
      decision: "approve",
    });

    const draftInput = screen.getByLabelText("可编辑接手草稿");
    await draftInput.fill("继续检查测试结果");
    await screen.getByRole("button", { name: "注入输入框" }).click();
    expect(onSendControl).toHaveBeenCalledWith({
      type: "agent.inject",
      payload: {
        windowId: "w-1",
        kind: "text",
        text: "继续检查测试结果",
        sendAfterInject: false,
      },
    });

    const fileInput = screen.container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();
    const file = new File(["hello"], "note.txt", { type: "text/plain" });
    const dt = new DataTransfer();
    dt.items.add(file);
    fileInput.files = dt.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    expect(onSendFile).toHaveBeenCalledWith({
      windowId: "w-1",
      file,
      kind: "file",
    });
  });

  it("renders mobile stage with collapsible floating pill, Luna watermark in keyboard trackpad/voice sheets, and manual approval banner", async () => {
    const onSendControl = vi.fn(() => true);
    const onSetThumbnailsSubscribed = vi.fn();
    await using screen = await render(
      <LunaDeskMobileStage
        device={mockDevice}
        sessionId="sess-m1"
        selectedWindowId="w-1"
        phase="live"
        error={null}
        stats={{ connectionType: "p2p", rttMs: 18, fps: 30, kbps: 1800 }}
        remoteStream={null}
        clipboardFeedback={null}
        remoteClipboard={null}
        fileTransfer={null}
        lastActionResult={null}
        viewGeometry={null}
        windowThumbnails={{}}
        onSetThumbnailsSubscribed={onSetThumbnailsSubscribed}
        onSelectWindow={() => undefined}
        onSendControl={onSendControl}
        onSendClipboardText={() => true}
        onSendClipboardImage={async () => true}
        onSendFile={async () => true}
        onCancelFileTransfer={() => undefined}
        onSelectView={() => undefined}
        onSetQuality={() => undefined}
        onSetAudio={() => undefined}
        onReconnect={() => undefined}
        onDisconnect={() => undefined}
        onDeviceUpdated={() => undefined}
      />,
    );

    expect(screen.container.textContent).toContain("待审批：Antigravity");
    await screen.getByRole("button", { name: "批准" }).click();
    expect(onSendControl).toHaveBeenCalledWith({
      type: "agent.approval",
      windowId: "w-1",
      decision: "approve",
    });

    // Open Input Deck (quick CLI bar + keyboard + trackpad with Luna moon watermark + 3-part mouse bar)
    await screen.getByRole("button", { name: "键盘与触控板" }).click();
    expect(screen.container.querySelector('[aria-label="虚拟触控板"] svg')).not.toBeNull();
    expect(screen.getByRole("button", { name: "左键" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "滚轮滑块" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "右键" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ctrl+C" })).toBeTruthy();

    // Open Voice Draft sheet with Luna moon watermark and default off send-enter
    await screen.getByRole("button", { name: "语音与文字草稿" }).click();
    expect(screen.container.textContent).toContain("点击说话转草稿");
    const enterToggle = screen.container.querySelector(
      'input[type="checkbox"]',
    ) as HTMLInputElement;
    expect(enterToggle.checked).toBe(false);

    // Collapse top pill
    await screen.getByRole("button", { name: "收起控制栏" }).click();
    expect(screen.getByRole("button", { name: "展开控制栏" })).toBeTruthy();
  });
});
