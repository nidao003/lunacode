import {
  ThreadId,
  type LunaDiscussion,
  type LunaDiscussionCreateFormat,
  type LunaDiscussionFormat,
  type LunaDiscussionMember,
  type LunaDiscussionPhase,
  type LunaDiscussionRequirementPreset,
  type LunaDiscussionRequirements,
  type LunaDiscussionTurn,
} from "@t3tools/contracts";

const LUNA_DISCUSSION_THREAD_PREFIX = "luna-disc:";

export function isLunaDiscussionMemberThreadId(id: string): boolean {
  return id.startsWith(LUNA_DISCUSSION_THREAD_PREFIX);
}

export function makeLunaDiscussionMemberThreadId(discussionId: string, memberId: string): ThreadId {
  return ThreadId.make(`${LUNA_DISCUSSION_THREAD_PREFIX}${discussionId}:${memberId}`);
}

export const DEFAULT_DISCUSSION_REQUIREMENTS: LunaDiscussionRequirements = {
  presets: ["consensus"],
};

export interface LunaDiscussionFormatMeta {
  readonly id: LunaDiscussionCreateFormat;
  readonly label: string;
  readonly hint: string;
}

export const LUNA_DISCUSSION_FORMATS: ReadonlyArray<LunaDiscussionFormatMeta> = [
  {
    id: "auto",
    label: "自动匹配（推荐）",
    hint: "根据议题关键词瞬间判别圆桌讨论、代码审查或并行调研（不消耗额外 Token）",
  },
  {
    id: "roundtable",
    label: "圆桌讨论",
    hint: "全员多轮发言碰撞，逐步形成共识与权衡建议",
  },
  {
    id: "review",
    label: "代码审查",
    hint: "先各自独立只读巡检，再交叉讨论，最后输出综合评审结论",
  },
  {
    id: "research",
    label: "并行调研",
    hint: "由第一位成员拆解子题并分工并行调查，最后汇总研究报告",
  },
];

export interface LunaDiscussionRequirementPresetMeta {
  readonly id: LunaDiscussionRequirementPreset;
  readonly label: string;
  readonly description: string;
}

export const LUNA_DISCUSSION_REQUIREMENT_PRESETS: ReadonlyArray<LunaDiscussionRequirementPresetMeta> =
  [
    { id: "consensus", label: "寻求共识", description: "聚焦最大公约数，输出可直接落地的方案" },
    { id: "critique", label: "严谨挑刺", description: "优先找边界条件、风险漏洞与反例" },
    { id: "debate", label: "辩论对抗", description: "按预设正反或不同立场交锋论证" },
    { id: "brainstorm", label: "发散脑暴", description: "多角度拓展备选方案，不急于收敛" },
    { id: "concise", label: "言简意赅", description: "只说结论、论据与风险点，控制篇幅" },
  ];

const REVIEW_KEYWORDS: ReadonlyArray<RegExp> = [
  /代码审查/i,
  /code\s*review/i,
  /\breview\b/i,
  /\bpr\b/i,
  /\bdiff\b/i,
  /安全审计/i,
  /漏洞/i,
  /评审/i,
  /bug\s*(?:排查|分析|修复)/i,
  /重构评估/i,
];

const RESEARCH_KEYWORDS: ReadonlyArray<RegExp> = [
  /调研/i,
  /技术选型/i,
  /对比分析/i,
  /选型对比/i,
  /架构对比/i,
  /基准测试/i,
  /\bbenchmark\b/i,
  /\bsurvey\b/i,
  /\bresearch\b/i,
  /\binvestigate\b/i,
  /比较.*方案/i,
  /vs\.?/i,
];

export function recommendDiscussionFormat(topic: string): LunaDiscussionFormat {
  const trimmed = topic.trim();
  if (!trimmed) return "roundtable";

  let reviewScore = 0;
  let researchScore = 0;

  for (const re of REVIEW_KEYWORDS) {
    if (re.test(trimmed)) reviewScore += 1;
  }
  for (const re of RESEARCH_KEYWORDS) {
    if (re.test(trimmed)) researchScore += 1;
  }

  if (reviewScore === 0 && researchScore === 0) return "roundtable";
  return reviewScore >= researchScore ? "review" : "research";
}

export function resolveDiscussionFormat(
  requested: LunaDiscussionCreateFormat | undefined,
  topic: string,
): LunaDiscussionFormat {
  if (!requested || requested === "auto") {
    return recommendDiscussionFormat(topic);
  }
  return requested;
}

export function parseMentions(
  content: string,
  members: ReadonlyArray<Pick<LunaDiscussionMember, "id" | "label">>,
): Array<string> {
  if (!content.includes("@")) return [];
  const sorted = [...members].sort((a, b) => b.label.length - a.label.length);
  const lower = content.toLowerCase();
  const matched: Array<string> = [];
  const seen = new Set<string>();

  for (const member of sorted) {
    const label = member.label.trim();
    if (!label) continue;
    const token = `@${label.toLowerCase()}`;
    const idx = lower.indexOf(token);
    if (idx === -1) continue;
    const afterChar = lower[idx + token.length];
    if (afterChar && !/[\s,，。.:：;；!！?？\n)]/.test(afterChar)) {
      continue;
    }
    if (!seen.has(member.id)) {
      seen.add(member.id);
      matched.push(member.id);
    }
  }
  return matched;
}

function formatPresetsGuidance(
  requirements: LunaDiscussionRequirements,
  memberId?: string,
): string {
  const lines: Array<string> = [];
  for (const presetId of requirements.presets) {
    const meta = LUNA_DISCUSSION_REQUIREMENT_PRESETS.find((item) => item.id === presetId);
    if (meta) {
      lines.push(`- ${meta.label}：${meta.description}`);
    }
  }
  if (
    memberId &&
    requirements.presets.includes("debate") &&
    requirements.debateStances?.[memberId]?.trim()
  ) {
    lines.push(`- **你的专属辩论立场**：${requirements.debateStances[memberId]!.trim()}`);
  }
  if (requirements.custom?.trim()) {
    lines.push(`- 补充要求：${requirements.custom.trim()}`);
  }
  return lines.length > 0 ? `## 讨论风格与约束\n${lines.join("\n")}` : "";
}

function formatTurnsTranscript(turns: ReadonlyArray<LunaDiscussionTurn>, limit = 16): string {
  if (turns.length === 0) return "（尚无历史发言）";
  const slice = turns.slice(-limit);
  return slice
    .map(
      (turn) =>
        `[第 ${turn.round} 轮 · ${turn.memberLabel}${turn.role === "user" ? "（发起人插话）" : ""}]\n${turn.content}`,
    )
    .join("\n\n---\n\n");
}

function buildMemberSystemContext(input: {
  readonly discussion: Pick<
    LunaDiscussion,
    "topic" | "format" | "requirements" | "members" | "maxRounds"
  >;
  readonly member: Pick<LunaDiscussionMember, "id" | "label">;
  readonly customAgentPrompt?: string | undefined;
}): string {
  const roster = input.discussion.members.map((m) => m.label).join("、");
  const reqSection = formatPresetsGuidance(input.discussion.requirements, input.member.id);
  const parts = [
    `你正在参与一场只读多智能体群聊讨论，你的身份是【${input.member.label}】。`,
    `同组参与成员：${roster}。`,
    "安全边界：你处于严格只读模式（read-only / plan），严禁修改、写入、删除工作区中的任何代码或文件。",
    `当前讨论主题：\n${input.discussion.topic}`,
  ];
  if (reqSection) parts.push(reqSection);
  if (input.customAgentPrompt?.trim()) {
    parts.push(`## 你的角色专业设定\n${input.customAgentPrompt.trim()}`);
  }
  return parts.join("\n\n");
}

export function buildRoundtablePrompt(input: {
  readonly discussion: LunaDiscussion;
  readonly member: LunaDiscussionMember;
  readonly isFirstTurnForMember: boolean;
  readonly userInterjection?: string | undefined;
}): string {
  const header = input.isFirstTurnForMember
    ? buildMemberSystemContext({ discussion: input.discussion, member: input.member })
    : `## 第 ${input.discussion.round}/${input.discussion.maxRounds} 轮圆桌讨论继续`;
  const transcript = formatTurnsTranscript(input.discussion.turns);
  const extra = input.userInterjection?.trim()
    ? `\n\n## 发起人刚补充的指令/提问\n${input.userInterjection.trim()}`
    : "";
  return `${header}\n\n## 当前为止的发言记录\n${transcript}${extra}\n\n请以【${input.member.label}】的视角发表本轮见解：回应相关同伴的关键观点（同意、补充或反对），指出遗漏之处并提出可执行建议。`;
}

export function buildReviewInspectPrompt(input: {
  readonly discussion: LunaDiscussion;
  readonly member: LunaDiscussionMember;
  readonly isFirstTurnForMember: boolean;
}): string {
  const header = input.isFirstTurnForMember
    ? buildMemberSystemContext({ discussion: input.discussion, member: input.member })
    : "## 代码审查：独立初检阶段";
  return `${header}\n\n请结合当前关联工作区或问题描述，先独立进行**只读**代码/方案审查。\n输出要求：\n1. 发现的明确问题（严重度 / 位置 / 原因）\n2. 潜在边界或并发风险\n3. 初步评审判断（PASS / NEEDS_CHANGES / BLOCKED）`;
}

export function buildReviewRoundPrompt(input: {
  readonly discussion: LunaDiscussion;
  readonly member: LunaDiscussionMember;
  readonly isFirstTurnForMember: boolean;
}): string {
  const header = input.isFirstTurnForMember
    ? buildMemberSystemContext({ discussion: input.discussion, member: input.member })
    : `## 代码审查交叉复核（第 ${input.discussion.round} 轮）`;
  const transcript = formatTurnsTranscript(input.discussion.turns);
  return `${header}\n\n## 已有审查意见\n${transcript}\n\n请核查其他审查员提出的质疑是否成立、是否存在误报或遗漏，收敛最终待改项列表。`;
}

function buildReviewVerdictPrompt(input: {
  readonly discussion: LunaDiscussion;
  readonly leadMember: LunaDiscussionMember;
  readonly isFirstTurnForMember: boolean;
}): string {
  const header = input.isFirstTurnForMember
    ? buildMemberSystemContext({ discussion: input.discussion, member: input.leadMember })
    : "## 代码审查：最终裁决汇总";
  const transcript = formatTurnsTranscript(input.discussion.turns, 24);
  return `${header}\n\n## 完整审查记录\n${transcript}\n\n请汇总所有审查结论：\n1. 在首行明确标注结论状态：\`VERDICT: PASS\`、\`VERDICT: NEEDS_CHANGES\` 或 \`VERDICT: BLOCKED\`\n2. 列出必须修复项（blocker）与可选优化项\n3. 给出简洁清晰的下一步验收/修改建议。`;
}

export function extractReviewVerdict(text: string): "PASS" | "NEEDS_CHANGES" | "BLOCKED" | null {
  const match = /\b(?:VERDICT|结论|裁决)\s*[:：]\s*(PASS|NEEDS_CHANGES|BLOCKED)\b/i.exec(text);
  if (match?.[1]) {
    return match[1].toUpperCase() as "PASS" | "NEEDS_CHANGES" | "BLOCKED";
  }
  if (/\bBLOCKED\b/i.test(text)) return "BLOCKED";
  if (/\bNEEDS_CHANGES\b/i.test(text)) return "NEEDS_CHANGES";
  if (/\bPASS\b/i.test(text)) return "PASS";
  return null;
}

export function buildResearchPlanPrompt(input: {
  readonly discussion: LunaDiscussion;
  readonly leadMember: LunaDiscussionMember;
  readonly investigators: ReadonlyArray<LunaDiscussionMember>;
  readonly isFirstTurnForMember: boolean;
}): string {
  const header = input.isFirstTurnForMember
    ? buildMemberSystemContext({ discussion: input.discussion, member: input.leadMember })
    : "## 并行调研：任务拆解";
  const targets = input.investigators.map((m) => `- ${m.label}`).join("\n");
  return `${header}\n\n你作为本次并行调研的主控拆解者，请将调研主题拆分成相互独立的子问题，分别指派给以下调研成员（每人一行，务必使用 \`- [成员名]: 子问题说明\` 格式）：\n${targets}`;
}

export function parseResearchAssignments(
  planText: string,
  investigators: ReadonlyArray<Pick<LunaDiscussionMember, "id" | "label">>,
  fallbackTopic: string,
): Map<string, string> {
  const result = new Map<string, string>();
  const lines = planText.split(/\r?\n/);

  for (const member of investigators) {
    const escaped = member.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const lineRe = new RegExp(`(?:^|[-*]\\s*)\\[?${escaped}\\]?\\s*[:：-]\\s*(.+)$`, "i");
    const matched = lines.map((line) => lineRe.exec(line.trim())).find(Boolean);
    if (matched?.[1]?.trim()) {
      result.set(member.id, matched[1].trim());
    } else {
      result.set(
        member.id,
        `围绕主题「${fallbackTopic}」，从【${member.label}】的专业视角独立收集关键事实、优缺点对比与风险。`,
      );
    }
  }
  return result;
}

export function buildResearchInvestigatePrompt(input: {
  readonly discussion: LunaDiscussion;
  readonly member: LunaDiscussionMember;
  readonly assignment: string;
  readonly planSummary: string;
  readonly isFirstTurnForMember: boolean;
}): string {
  const header = input.isFirstTurnForMember
    ? buildMemberSystemContext({ discussion: input.discussion, member: input.member })
    : "## 并行调研：独立调查阶段";
  return `${header}\n\n## 总体拆解框架\n${input.planSummary}\n\n## 指派给你的子课题\n${input.assignment}\n\n请只读调研并给出结构化发现、关键依据与局限性。`;
}

function buildResearchSynthesizePrompt(input: {
  readonly discussion: LunaDiscussion;
  readonly leadMember: LunaDiscussionMember;
  readonly isFirstTurnForMember: boolean;
}): string {
  const header = input.isFirstTurnForMember
    ? buildMemberSystemContext({ discussion: input.discussion, member: input.leadMember })
    : "## 并行调研：综合结论生成";
  const transcript = formatTurnsTranscript(input.discussion.turns, 24);
  return `${header}\n\n## 各成员调研发现\n${transcript}\n\n请汇总形成最终结构化调研结论：核心发现、方案对比/推荐选型、落地注意事项与后续待办。`;
}

export function buildConclusionPrompt(input: {
  readonly discussion: LunaDiscussion;
  readonly synthesizer: LunaDiscussionMember;
  readonly isFirstTurnForMember: boolean;
}): string {
  if (input.discussion.format === "review") {
    return buildReviewVerdictPrompt({
      discussion: input.discussion,
      leadMember: input.synthesizer,
      isFirstTurnForMember: input.isFirstTurnForMember,
    });
  }
  if (input.discussion.format === "research") {
    return buildResearchSynthesizePrompt({
      discussion: input.discussion,
      leadMember: input.synthesizer,
      isFirstTurnForMember: input.isFirstTurnForMember,
    });
  }
  const header = input.isFirstTurnForMember
    ? buildMemberSystemContext({ discussion: input.discussion, member: input.synthesizer })
    : "## 圆桌讨论：生成最终结论";
  const transcript = formatTurnsTranscript(input.discussion.turns, 24);
  return `${header}\n\n## 完整讨论记录\n${transcript}\n\n请汇总所有成员观点，输出清晰可执行的最终结论（包含：达成共识、遗留分歧、推荐下一步行动清单）。`;
}

export type DiscussionNextAction =
  | {
      readonly action: "next_round";
      readonly nextPhase: LunaDiscussionPhase;
      readonly round: number;
    }
  | { readonly action: "conclude"; readonly nextPhase: LunaDiscussionPhase }
  | { readonly action: "pause"; readonly nextPhase: LunaDiscussionPhase };

export function resolveNextStep(
  discussion: Pick<LunaDiscussion, "format" | "phase" | "round" | "maxRounds">,
): DiscussionNextAction {
  if (discussion.format === "review") {
    if (discussion.phase === "review_inspecting") {
      if (discussion.round >= discussion.maxRounds) {
        return { action: "conclude", nextPhase: "review_verdict" };
      }
      return { action: "next_round", nextPhase: "review_round", round: discussion.round + 1 };
    }
    if (discussion.phase === "review_round") {
      if (discussion.round >= discussion.maxRounds) {
        return { action: "conclude", nextPhase: "review_verdict" };
      }
      return { action: "next_round", nextPhase: "review_round", round: discussion.round + 1 };
    }
    return { action: "conclude", nextPhase: "review_verdict" };
  }

  if (discussion.format === "research") {
    if (discussion.phase === "research_planning") {
      return {
        action: "next_round",
        nextPhase: "research_investigating",
        round: Math.max(2, discussion.round + 1),
      };
    }
    return { action: "conclude", nextPhase: "research_synthesizing" };
  }

  if (discussion.round >= discussion.maxRounds) {
    return { action: "conclude", nextPhase: "concluding" };
  }
  return { action: "next_round", nextPhase: "discussing", round: discussion.round + 1 };
}

export function initialPhaseForFormat(format: LunaDiscussionFormat): LunaDiscussionPhase {
  switch (format) {
    case "review":
      return "review_inspecting";
    case "research":
      return "research_planning";
    case "roundtable":
      return "discussing";
  }
}
