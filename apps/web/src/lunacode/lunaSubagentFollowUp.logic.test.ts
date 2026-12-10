import { describe, expect, it } from "vite-plus/test";

import { buildSubagentFollowUpDraft } from "./lunaSubagentFollowUp.logic";

describe("buildSubagentFollowUpDraft", () => {
  it("builds follow-up title and bounded context from subagent goal and result", () => {
    const longGoal = "g".repeat(500);
    const longResult = "r".repeat(700);
    const draft = buildSubagentFollowUpDraft({
      title: "  Code Reviewer  ",
      subagent: {
        prompt: longGoal,
        progress: "ignored progress when result exists",
        result: longResult,
      },
    });

    expect(draft.title).toBe("追问：Code Reviewer");
    expect(draft.extraContext).toContain("上次委派任务：Code Reviewer");
    expect(draft.extraContext).toContain(`原始目标：${"g".repeat(400)}`);
    expect(draft.extraContext).not.toContain("g".repeat(401));
    expect(draft.extraContext).toContain(`上次结论摘要：${"r".repeat(600)}`);
    expect(draft.extraContext).not.toContain("r".repeat(601));
  });

  it("falls back to progress when result is null", () => {
    const draft = buildSubagentFollowUpDraft({
      title: "",
      subagent: {
        prompt: "Check CI logs",
        progress: "Scanning job 2",
        result: null,
      },
    });

    expect(draft.title).toBe("追问：Subagent");
    expect(draft.extraContext).toBe(
      "上次委派任务：Subagent\n原始目标：Check CI logs\n上次结论摘要：Scanning job 2",
    );
  });
});
