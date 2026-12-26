import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  LunaDiscussion,
  LunaDiscussionCreateFormat,
  LunaDiscussionFormat,
  LunaDiscussionMember,
  LunaDiscussionPhase,
  LunaDiscussionRequirementPreset,
  LunaDiscussionRequirements,
  LunaDiscussionTurn,
} from "@t3tools/contracts/lunaDiscussions";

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

export const LUNA_DISCUSSION_PRESET_TEMPLATES: Record<LunaDiscussionRequirementPreset, string> = {
  concise:
    "- 观点要具体，给出理由；不确定的地方直接说不确定。\n- 每次发言尽量控制在 600 字以内，除非主题确实需要更多。",
  consensus:
    "- 聚焦最大公约数，主动回应同伴的关键观点。\n- 明确列出达成共识的结论与可直接落地的下一步行动。",
  critique:
    "- 优先排查边界条件、并发/安全风险与潜在反例。\n- 对每个质疑给出具体触发场景和可验证的改进建议。",
  debate:
    "- 严格围绕各自设定的立场充分论证，直接反驳对方论据。\n- 区分事实依据与价值权衡，避免过早和稀泥。",
  brainstorm:
    "- 从不同维度提出至少 2-3 个差异化备选方案，不急于收敛。\n- 说明每个方案的适用前提、收益与主要代价。",
};

export const DEFAULT_DRAFT_DISCUSSION_REQUIREMENTS: LunaDiscussionRequirements = {
  presets: ["concise"],
  custom: LUNA_DISCUSSION_PRESET_TEMPLATES.concise,
};

interface LunaDiscussionRequirementPresetMeta {
  readonly id: LunaDiscussionRequirementPreset;
  readonly label: string;
  readonly description: string;
}

const LUNA_DISCUSSION_REQUIREMENT_PRESETS: ReadonlyArray<LunaDiscussionRequirementPresetMeta> = [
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

export function resolveHostMember<TMember extends Pick<LunaDiscussionMember, "id">>(discussion: {
  readonly members: ReadonlyArray<TMember>;
  readonly hostMemberId?: string | undefined;
}): TMember | undefined {
  return discussion.members.find((m) => m.id === discussion.hostMemberId) ?? discussion.members[0];
}

export interface LunaDiscussionTurnEstimate {
  readonly resolvedFormat: LunaDiscussionFormat;
  readonly minTurns: number;
  readonly maxTurns: number;
  readonly flowText: string;
  readonly summaryText: string;
}

const FLOW_TEXT_BY_FORMAT: Record<LunaDiscussionFormat, string> = {
  roundtable: "独立作答 → 互相回应 → 主持人总结",
  review: "独立巡检 → 交叉复核 → 主持人裁决",
  research: "主持人拆解 → 并行调研 → 主持人汇总",
};

export function estimateDiscussionTurns(input: {
  readonly format: LunaDiscussionCreateFormat;
  readonly topic: string;
  readonly memberCount: number;
  readonly maxRounds: number;
}): LunaDiscussionTurnEstimate {
  const members = Math.max(2, input.memberCount);
  const rounds = Math.max(1, input.maxRounds);
  const resolvedFormat = resolveDiscussionFormat(input.format, input.topic);
  const flowText = FLOW_TEXT_BY_FORMAT[resolvedFormat];
  const minTurns = members + 1;
  const maxTurns = resolvedFormat === "research" ? members + 1 : members * rounds + 1;

  const isAutoEmpty = input.format === "auto" && input.topic.trim() === "";
  const summaryText =
    isAutoEmpty && minTurns !== maxTurns
      ? `最多 ${minTurns}-${maxTurns} 次发言`
      : `最多 ${maxTurns} 次发言`;

  return {
    resolvedFormat,
    minTurns,
    maxTurns,
    flowText,
    summaryText,
  };
}

export function buildMemberAliasMap(
  members: ReadonlyArray<Pick<LunaDiscussionMember, "id">>,
): Map<string, string> {
  const map = new Map<string, string>();
  members.forEach((member, idx) => {
    const suffix = idx < 26 ? String.fromCharCode(65 + idx) : String(idx + 1);
    map.set(member.id, `成员 ${suffix}`);
  });
  return map;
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
  member?: Pick<LunaDiscussionMember, "id" | "stance">,
): string {
  const lines: Array<string> = [];
  if (requirements.custom !== undefined) {
    const customTrimmed = requirements.custom.trim();
    if (customTrimmed) {
      lines.push(customTrimmed);
    }
  } else {
    for (const presetId of requirements.presets) {
      const meta = LUNA_DISCUSSION_REQUIREMENT_PRESETS.find((item) => item.id === presetId);
      if (meta) {
        lines.push(`- ${meta.label}：${meta.description}`);
      }
    }
  }

  const stance =
    member?.stance?.trim() ||
    (member ? requirements.debateStances?.[member.id]?.trim() : undefined);
  if (stance) {
    lines.push(`- **你的讨论立场/角度**：${stance}`);
  }
  return lines.length > 0 ? `## 讨论风格与约束\n${lines.join("\n")}` : "";
}

function formatTurnSpeakerLabel(
  turn: Pick<LunaDiscussionTurn, "role" | "memberId" | "memberLabel">,
  aliasMap: ReadonlyMap<string, string> | null,
): string {
  if (!aliasMap || turn.role !== "member" || !turn.memberId) {
    return turn.memberLabel;
  }
  const alias = aliasMap.get(turn.memberId);
  if (!alias) return turn.memberLabel;
  return turn.memberLabel.includes("（总结）") ? `${alias}（总结）` : alias;
}

function formatTurnsTranscript(
  turns: ReadonlyArray<LunaDiscussionTurn>,
  limit = 16,
  aliasMap: ReadonlyMap<string, string> | null = null,
): string {
  if (turns.length === 0) return "（尚无历史发言）";
  const slice = turns.slice(-limit);
  return slice
    .map(
      (turn) =>
        `[第 ${turn.round} 轮 · ${formatTurnSpeakerLabel(turn, aliasMap)}${turn.role === "user" ? "（发起人插话）" : ""}]\n${turn.content}`,
    )
    .join("\n\n---\n\n");
}

function resolveTranscriptAliasMap(
  discussion: Pick<LunaDiscussion, "requirements" | "members">,
): Map<string, string> | null {
  return discussion.requirements.anonymousPeerReview === true
    ? buildMemberAliasMap(discussion.members)
    : null;
}

export function selectDeltaTurnsForMember(input: {
  readonly turns: readonly LunaDiscussionTurn[];
  readonly lastSeenTurnId?: string | undefined;
  readonly currentMemberId: string;
  readonly fallbackLimit: number;
}): readonly LunaDiscussionTurn[] {
  let slice: readonly LunaDiscussionTurn[];
  if (input.lastSeenTurnId !== undefined) {
    const idx = input.turns.findIndex((t) => t.id === input.lastSeenTurnId);
    slice = idx >= 0 ? input.turns.slice(idx + 1) : input.turns.slice(-input.fallbackLimit);
  } else {
    slice = input.turns.slice(-input.fallbackLimit);
  }
  // Never echo a member's own previous replies back into its own persistent thread.
  return slice.filter(
    (turn) => !(turn.role === "member" && turn.memberId === input.currentMemberId),
  );
}

function buildTranscriptSection(input: {
  readonly discussion: LunaDiscussion;
  readonly member: Pick<LunaDiscussionMember, "id" | "lastSeenTurnId">;
  readonly isFirstTurnForMember: boolean;
  readonly lastSeenTurnId?: string | undefined;
  readonly fallbackLimit: number;
  readonly fullHeading: string;
}): { readonly section: string; readonly turnsShown: readonly LunaDiscussionTurn[] } {
  const aliasMap = resolveTranscriptAliasMap(input.discussion);
  if (!input.isFirstTurnForMember) {
    const deltaTurns = selectDeltaTurnsForMember({
      turns: input.discussion.turns,
      lastSeenTurnId: input.lastSeenTurnId ?? input.member.lastSeenTurnId,
      currentMemberId: input.member.id,
      fallbackLimit: input.fallbackLimit,
    });
    if (deltaTurns.length === 0) {
      return { section: "", turnsShown: [] };
    }
    return {
      section: `\n\n## 自你上次发言以来的新增讨论\n${formatTurnsTranscript(deltaTurns, input.fallbackLimit, aliasMap)}`,
      turnsShown: deltaTurns.slice(-input.fallbackLimit),
    };
  }
  const slice = input.discussion.turns.slice(-input.fallbackLimit);
  return {
    section: `\n\n${input.fullHeading}\n${formatTurnsTranscript(input.discussion.turns, input.fallbackLimit, aliasMap)}`,
    turnsShown: slice,
  };
}

function buildMemberSystemContext(input: {
  readonly discussion: Pick<
    LunaDiscussion,
    "topic" | "format" | "requirements" | "members" | "maxRounds"
  >;
  readonly member: Pick<LunaDiscussionMember, "id" | "label" | "stance">;
  readonly customAgentPrompt?: string | undefined;
}): string {
  const anonymous = input.discussion.requirements.anonymousPeerReview === true;
  const aliasMap = anonymous ? buildMemberAliasMap(input.discussion.members) : null;
  const selfAlias = aliasMap?.get(input.member.id);
  const selfIdentity = selfAlias ? `${selfAlias}（${input.member.label}）` : input.member.label;
  const roster = aliasMap
    ? input.discussion.members.map((m) => aliasMap.get(m.id) ?? m.label).join("、")
    : input.discussion.members.map((m) => m.label).join("、");
  const reqSection = formatPresetsGuidance(input.discussion.requirements, input.member);
  const parts = [
    `你正在参与一场只读多智能体群聊讨论，你的身份是【${selfIdentity}】。`,
    `同组参与成员：${roster}。`,
    "安全边界：你处于严格只读模式（read-only / plan），严禁修改、写入、删除工作区中的任何代码或文件。",
    ...(anonymous
      ? ["匿名互评已开启：其他成员的身份与模型名已匿名化为代号，请仅依据论点本身回应与评估。"]
      : []),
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
  readonly lastSeenTurnId?: string | undefined;
  readonly userInterjection?: string | undefined;
}): string {
  const header = input.isFirstTurnForMember
    ? buildMemberSystemContext({ discussion: input.discussion, member: input.member })
    : `## 第 ${input.discussion.round}/${input.discussion.maxRounds} 轮圆桌讨论继续`;
  const { section, turnsShown } = buildTranscriptSection({
    discussion: input.discussion,
    member: input.member,
    isFirstTurnForMember: input.isFirstTurnForMember,
    lastSeenTurnId: input.lastSeenTurnId,
    fallbackLimit: 16,
    fullHeading: "## 当前为止的发言记录",
  });
  const trimmedInterjection = input.userInterjection?.trim();
  const interjectionAlreadyShown =
    trimmedInterjection !== undefined &&
    trimmedInterjection.length > 0 &&
    turnsShown.some((turn) => turn.role === "user" && turn.content.trim() === trimmedInterjection);
  const extra =
    trimmedInterjection && !interjectionAlreadyShown
      ? `\n\n## 发起人刚补充的指令/提问\n${trimmedInterjection}`
      : "";
  return `${header}${section}${extra}\n\n请以【${input.member.label}】的视角发表本轮见解：回应相关同伴的关键观点（同意、补充或反对），指出遗漏之处并提出可执行建议。`;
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
  readonly lastSeenTurnId?: string | undefined;
}): string {
  const header = input.isFirstTurnForMember
    ? buildMemberSystemContext({ discussion: input.discussion, member: input.member })
    : `## 代码审查交叉复核（第 ${input.discussion.round} 轮）`;
  const { section } = buildTranscriptSection({
    discussion: input.discussion,
    member: input.member,
    isFirstTurnForMember: input.isFirstTurnForMember,
    lastSeenTurnId: input.lastSeenTurnId,
    fallbackLimit: 16,
    fullHeading: "## 已有审查意见",
  });
  return `${header}${section}\n\n请核查其他审查员提出的质疑是否成立、是否存在误报或遗漏，收敛最终待改项列表。`;
}

function buildReviewVerdictPrompt(input: {
  readonly discussion: LunaDiscussion;
  readonly leadMember: LunaDiscussionMember;
  readonly isFirstTurnForMember: boolean;
  readonly lastSeenTurnId?: string | undefined;
}): string {
  const header = input.isFirstTurnForMember
    ? buildMemberSystemContext({ discussion: input.discussion, member: input.leadMember })
    : "## 代码审查：最终裁决汇总";
  const { section } = buildTranscriptSection({
    discussion: input.discussion,
    member: input.leadMember,
    isFirstTurnForMember: input.isFirstTurnForMember,
    lastSeenTurnId: input.lastSeenTurnId,
    fallbackLimit: 24,
    fullHeading: "## 完整审查记录",
  });
  return `${header}${section}\n\n请汇总所有审查结论：\n1. 在首行明确标注结论状态：\`VERDICT: PASS\`、\`VERDICT: NEEDS_CHANGES\` 或 \`VERDICT: BLOCKED\`\n2. 列出必须修复项（blocker）与可选优化项\n3. 给出简洁清晰的下一步验收/修改建议。`;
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
  const aliasMap = resolveTranscriptAliasMap(input.discussion);
  const targets = input.investigators.map((m) => `- ${aliasMap?.get(m.id) ?? m.label}`).join("\n");
  return `${header}\n\n你作为本次并行调研的主控拆解者，请将调研主题拆分成相互独立的子问题，分别指派给以下调研成员（每人一行，务必使用 \`- [成员名]: 子问题说明\` 格式）：\n${targets}`;
}

export function parseResearchAssignments(
  planText: string,
  investigators: ReadonlyArray<Pick<LunaDiscussionMember, "id" | "label">>,
  fallbackTopic: string,
  aliasMap?: ReadonlyMap<string, string> | null,
): Map<string, string> {
  const result = new Map<string, string>();
  const lines = planText.split(/\r?\n/);

  for (const member of investigators) {
    const candidateNames = [member.label, aliasMap?.get(member.id)].filter(
      (value): value is string => Boolean(value?.trim()),
    );
    let assignmentText: string | undefined;
    for (const candidateName of candidateNames) {
      const escaped = candidateName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const lineRe = new RegExp(`(?:^|[-*]\\s*)\\[?${escaped}\\]?\\s*[:：-]\\s*(.+)$`, "i");
      const matched = lines.map((line) => lineRe.exec(line.trim())).find(Boolean);
      if (matched?.[1]?.trim()) {
        assignmentText = matched[1].trim();
        break;
      }
    }
    if (assignmentText) {
      result.set(member.id, assignmentText);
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
  readonly lastSeenTurnId?: string | undefined;
}): string {
  const header = input.isFirstTurnForMember
    ? buildMemberSystemContext({ discussion: input.discussion, member: input.leadMember })
    : "## 并行调研：综合结论生成";
  const { section } = buildTranscriptSection({
    discussion: input.discussion,
    member: input.leadMember,
    isFirstTurnForMember: input.isFirstTurnForMember,
    lastSeenTurnId: input.lastSeenTurnId,
    fallbackLimit: 24,
    fullHeading: "## 各成员调研发现",
  });
  return `${header}${section}\n\n请汇总形成最终结构化调研结论：核心发现、方案对比/推荐选型、落地注意事项与后续待办。`;
}

export function buildConclusionPrompt(input: {
  readonly discussion: LunaDiscussion;
  readonly synthesizer: LunaDiscussionMember;
  readonly isFirstTurnForMember: boolean;
  readonly lastSeenTurnId?: string | undefined;
}): string {
  if (input.discussion.format === "review") {
    return buildReviewVerdictPrompt({
      discussion: input.discussion,
      leadMember: input.synthesizer,
      isFirstTurnForMember: input.isFirstTurnForMember,
      lastSeenTurnId: input.lastSeenTurnId,
    });
  }
  if (input.discussion.format === "research") {
    return buildResearchSynthesizePrompt({
      discussion: input.discussion,
      leadMember: input.synthesizer,
      isFirstTurnForMember: input.isFirstTurnForMember,
      lastSeenTurnId: input.lastSeenTurnId,
    });
  }
  const header = input.isFirstTurnForMember
    ? buildMemberSystemContext({ discussion: input.discussion, member: input.synthesizer })
    : "## 圆桌讨论：生成最终结论";
  const { section } = buildTranscriptSection({
    discussion: input.discussion,
    member: input.synthesizer,
    isFirstTurnForMember: input.isFirstTurnForMember,
    lastSeenTurnId: input.lastSeenTurnId,
    fallbackLimit: 24,
    fullHeading: "## 完整讨论记录",
  });
  return `${header}${section}\n\n请汇总所有成员观点，输出清晰可执行的最终结论（包含：达成共识、遗留分歧、推荐下一步行动清单）。`;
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
