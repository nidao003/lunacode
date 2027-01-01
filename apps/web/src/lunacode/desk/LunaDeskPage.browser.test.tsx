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

  it("renders mobile stage with split Sharkode IME bar, keyboard/trackpad deck, Snug virtual display & pinyin App Library, and manual approval banner", async () => {
    const onSendControl = vi.fn(() => true);
    const onSendTextInput = vi.fn(() => true);
    const onSetVirtualDisplay = vi.fn(() => true);
    const onFitWindow = vi.fn(() => true);
    const onAdjustWindowZoom = vi.fn(() => true);
    const onRefreshCatalog = vi.fn(() => true);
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
        virtualDisplay={null}
        catalogWindows={[
          {
            windowId: "w-1",
            appId: "antigravity",
            appName: "Antigravity",
            windowTitle: "lunacode - Build",
            isAgent: true,
            isMinimized: false,
            width: 1440,
            height: 900,
          },
          {
            windowId: "w-notes",
            appId: "generic",
            appName: "备忘录",
            bundleId: "com.apple.Notes",
            windowTitle: "周报",
            isAgent: false,
            isMinimized: false,
            width: 800,
            height: 600,
          },
        ]}
        windowThumbnails={{}}
        onSetThumbnailsSubscribed={onSetThumbnailsSubscribed}
        onSelectWindow={() => undefined}
        onSendControl={onSendControl}
        onSendTextInput={onSendTextInput}
        onSetVirtualDisplay={onSetVirtualDisplay}
        onFitWindow={onFitWindow}
        onAdjustWindowZoom={onAdjustWindowZoom}
        onRefreshCatalog={onRefreshCatalog}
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

    // Open Sharkode PhoneInputBar (native Chinese IME direct input)
    await screen.getByRole("button", { name: "手机输入法" }).click();
    const imeInput = screen.container.querySelector(
      'input[placeholder*="手机输入法"]',
    ) as HTMLInputElement;
    expect(imeInput).not.toBeNull();
    await screen.getByPlaceholder("直接用手机输入法/语音听写输入到电脑…").fill("你好 Mac");
    await screen.getByRole("button", { name: "发送到电脑" }).click();
    expect(onSendTextInput).toHaveBeenCalledWith("你好 Mac", {
      sendEnter: true,
      windowId: "w-1",
    });

    // Switch to Keyboard + Trackpad split deck (no clipping, Luna watermark, 3-part mouse bar)
    await screen.getByRole("button", { name: "切换到虚拟键盘与触控板" }).click();
    expect(screen.container.querySelector('[aria-label="虚拟触控板"] svg')).not.toBeNull();
    expect(screen.getByRole("button", { name: "左键" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "滚轮滑块" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "右键" })).toBeTruthy();

    // Open Snug App Library & verify pinyin initials search ("bwl" -> "备忘录") + virtual display toggle
    await screen.getByRole("button", { name: "App 资源库与窗口" }).click();
    expect(onRefreshCatalog).toHaveBeenCalled();
    await screen.getByPlaceholder("搜应用或窗口（支持拼音如 bwl / wx / zd）").fill("bwl");
    const appLibrary = screen.container.querySelector('[data-luna-app-library="true"]');
    expect(appLibrary?.textContent).toContain("备忘录");
    expect(appLibrary?.textContent).not.toContain("lunacode - Build");

    await screen.getByRole("button", { name: "竖屏" }).click();
    expect(onSetVirtualDisplay).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true, orientation: "portrait", fitWindowId: "w-1" }),
    );
  });
});
