import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";

export interface SubagentFollowUpDraft {
  readonly title: string;
  readonly extraContext: string;
}

/**
 * Builds pre-filled dialog fields for following up on a completed or active subagent
 * inside the unified Subagents panel without sending any extra LLM summarization request.
 */
export function buildSubagentFollowUpDraft(input: {
  readonly title: string;
  readonly subagent: Pick<OrchestrationV2Subagent, "prompt" | "progress" | "result">;
}): SubagentFollowUpDraft {
  const normalizedTitle = input.title.trim() || "Subagent";
  const rawGoal = input.subagent.prompt.trim();
  const rawSummary = (input.subagent.result ?? input.subagent.progress)?.trim() ?? "";
  const extraContext = [
    `上次委派任务：${normalizedTitle}`,
    rawGoal ? `原始目标：${rawGoal.slice(0, 400)}` : null,
    rawSummary ? `上次结论摘要：${rawSummary.slice(0, 600)}` : null,
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");

  return {
    title: `追问：${normalizedTitle}`,
    extraContext,
  };
}
