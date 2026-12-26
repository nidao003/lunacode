import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import { describe, expect, it } from "vite-plus/test";

import {
  claimMergedNaming,
  deriveLocalBranchSlug,
  deriveLocalThreadTitle,
  hasMergedNamingClaim,
  prepareNamingMessage,
  releaseMergedNamingClaim,
  resolveAutoNamingMode,
  sanitizeNamingSeedText,
} from "./backgroundNamingPolicy.ts";

describe("backgroundNamingPolicy", () => {
  it("resolves auto naming mode with local as default", () => {
    expect(resolveAutoNamingMode({})).toBe("local");
    expect(resolveAutoNamingMode({ LUNACODE_AUTO_NAMING_MODE: "" })).toBe("local");
    expect(resolveAutoNamingMode({ LUNACODE_AUTO_NAMING_MODE: "unknown" })).toBe("local");
    expect(resolveAutoNamingMode({ LUNACODE_AUTO_NAMING_MODE: "ai-merged" })).toBe("ai-merged");
    expect(resolveAutoNamingMode({ LUNACODE_AUTO_NAMING_MODE: "AI-MERGED" })).toBe("ai-merged");
    expect(resolveAutoNamingMode({ LUNACODE_AUTO_NAMING_MODE: "off" })).toBe("off");
  });

  it("strips t3 context tags, image placeholders, and code fences", () => {
    const cleaned = sanitizeNamingSeedText(
      '<t3_context file="a.ts">secret</t3_context>\n[Image #1] 修复登录超时问题\n```ts\nconst x = 1;\n```',
    );
    expect(cleaned).toBe("修复登录超时问题");
  });

  it("derives readable local thread titles for Chinese, English, and empty inputs", () => {
    expect(deriveLocalThreadTitle("[Image #1]")).toBe("New thread");
    expect(deriveLocalThreadTitle("## 修复支付回调超时重试逻辑。顺便清理旧注释")).toBe(
      "修复支付回调超时重试逻辑",
    );
    const longChinese = "优化多智能体群聊讨论在并发回写阶段的历史裁剪与游标更新逻辑以避免重复发送";
    const truncated = deriveLocalThreadTitle(longChinese, 24);
    expect(truncated.length).toBeLessThanOrEqual(24);
    expect(truncated.endsWith("…")).toBe(true);

    const english = deriveLocalThreadTitle(
      "Investigate why Claude 1M sessions preload all MCP tool schemas on first turn",
      40,
    );
    expect(english.length).toBeLessThanOrEqual(40);
    expect(english.endsWith("…")).toBe(true);
  });

  it("derives deterministic branch slugs across semantic, static, and non-ASCII inputs", () => {
    const semanticFix = deriveLocalBranchSlug("Fix OAuth token refresh race condition", {
      mode: "semantic",
      fallbackHash: "a1b2c3d4",
    });
    expect(semanticFix).toBe("fix/fix-oauth-token-refresh-a1b2c3d4");

    const chineseStatic = deriveLocalBranchSlug("修复中文分支名截断问题", {
      mode: "static",
      prefix: "luna",
      fallbackHash: "deadbeef",
    });
    expect(chineseStatic).toBe("luna/task-deadbeef");

    const customDefault = deriveLocalBranchSlug("Refactor session handoff budget", {
      fallbackHash: "12345678",
    });
    expect(customDefault).toBe("refactor-session-handoff-budget-12345678");
  });

  it("strips image attachments when text is present and keeps them for image-only prompts", () => {
    const img = {
      type: "image" as const,
      id: ChatAttachmentId.make("img-1"),
      name: "shot.png",
      mimeType: "image/png",
      sizeBytes: 128,
    };

    const withText = prepareNamingMessage("[Image #1]   Fix login button alignment", [img]);
    expect(withText.message).toBe("Fix login button alignment");
    expect(withText.attachments).toEqual([]);

    const imageOnly = prepareNamingMessage("[Image #1]", [img]);
    expect(imageOnly.message).toBe("[Image #1]");
    expect(imageOnly.attachments).toEqual([img]);

    const longText = prepareNamingMessage("a".repeat(5_000), [img]);
    expect(longText.message.length).toBe(4_000);
  });

  it("tracks and releases merged naming claims per thread", () => {
    const threadId = ThreadId.make("thread-merged-claim-test");
    expect(hasMergedNamingClaim(threadId)).toBe(false);
    claimMergedNaming(threadId);
    expect(hasMergedNamingClaim(threadId)).toBe(true);
    releaseMergedNamingClaim(threadId);
    expect(hasMergedNamingClaim(threadId)).toBe(false);
  });
});
