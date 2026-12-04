import { describe, expect, it } from "vite-plus/test";
import {
  parseLunaAgentMarkdown,
  serializeLunaAgentMarkdown,
  slugifyAgentId,
} from "./lunaAgentMarkdown.ts";

describe("lunaAgentMarkdown", () => {
  it("round-trips LunaCode agent preset markdown losslessly", () => {
    const preset = {
      id: "code-reviewer",
      name: "代码审查员",
      description: "只读审查变更风险与回归问题。",
      accessMode: "read-only" as const,
      delegationRole: "review" as const,
      providerInstanceId: "claude-main",
      model: "claude-sonnet-4-5",
      isolation: "shared" as const,
      tags: ["审查", "只读"],
      prompt: "## 工作职责\n\n仅排查问题，不改文件。",
    };

    const markdown = serializeLunaAgentMarkdown(preset);
    const parsed = parseLunaAgentMarkdown(markdown);

    expect(parsed).toEqual(preset);
  });

  it("imports Claude Code .claude/agents markdown with plan / read-only tools inference", () => {
    const claudeMd = `---
name: Security Auditor
description: Audits auth boundaries and path traversal risks
model: claude-opus-4-5
permissionMode: plan
tools: Read, Grep, Glob
---

Inspect handlers strictly read-only and report findings with file paths.
`;
    const parsed = parseLunaAgentMarkdown(claudeMd);
    expect(parsed.id).toBe("security-auditor");
    expect(parsed.name).toBe("Security Auditor");
    expect(parsed.accessMode).toBe("read-only");
    expect(parsed.delegationRole).toBe("research");
    expect(parsed.model).toBe("claude-opus-4-5");
    expect(parsed.prompt).toContain("Inspect handlers strictly read-only");
  });

  it("infers develop mode when write tools are explicitly configured", () => {
    const devMd = `---
name: Fix Worker
description: Applies bug fixes and runs tests
permissionMode: acceptEdits
tools:
  - Read
  - Edit
  - Bash
---

Fix failing tests.
`;
    const parsed = parseLunaAgentMarkdown(devMd);
    expect(parsed.accessMode).toBe("develop");
    expect(parsed.delegationRole).toBe("test");
  });

  it("handles plain markdown without frontmatter using fallback ids", () => {
    const parsed = parseLunaAgentMarkdown("Analyze logs only.", {
      fallbackId: "log-reader",
      fallbackName: "日志阅读员",
    });
    expect(parsed.id).toBe("log-reader");
    expect(parsed.name).toBe("日志阅读员");
    expect(parsed.accessMode).toBe("read-only");
    expect(parsed.prompt).toBe("Analyze logs only.");
  });

  it("sanitizes unsafe names into valid preset ids", () => {
    expect(slugifyAgentId("../../My Custom Agent.md")).toBe("my-custom-agent");
    expect(slugifyAgentId("中文名称", "fallback-id")).toBe("fallback-id");
  });
});
