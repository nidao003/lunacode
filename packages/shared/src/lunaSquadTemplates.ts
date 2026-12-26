import type { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import type {
  LunaAgentPresetId,
  LunaSquad,
  LunaSquadMember,
  LunaSquadUpsertInput,
} from "@t3tools/contracts/lunaAgents";

export const MIN_SQUAD_TOTAL_MEMBERS = 2;
export const MAX_SQUAD_TOTAL_MEMBERS = 5;
export const DEFAULT_CAPTAIN_LABEL = "队长";
export const DEFAULT_CAPTAIN_ROLE_SUMMARY = "拆分工作、协调开发与审查，汇总验证并提交成果。";

export interface SquadTemplateProviderHint {
  readonly instanceId: string;
  readonly driverKind: string;
  readonly defaultModelSlug?: string | undefined;
}

export interface LunaSquadTemplateDefinition {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly buildSeed: (providers: ReadonlyArray<SquadTemplateProviderHint>) => LunaSquadUpsertInput;
}

function asPresetId(value: string): LunaAgentPresetId {
  return value as LunaAgentPresetId;
}

function asNonEmpty(value: string): typeof TrimmedNonEmptyString.Type {
  return value as typeof TrimmedNonEmptyString.Type;
}

function pickPrimaryAndSecondaryProviders(providers: ReadonlyArray<SquadTemplateProviderHint>): {
  readonly primary?: SquadTemplateProviderHint | undefined;
  readonly secondary?: SquadTemplateProviderHint | undefined;
} {
  const primary = providers[0];
  if (!primary) return {};
  const secondary =
    providers.find((candidate) => candidate.instanceId !== primary.instanceId) ?? primary;
  return { primary, secondary };
}

export function createDefaultSquadSeed(options: {
  readonly providers: ReadonlyArray<SquadTemplateProviderHint>;
}): LunaSquadUpsertInput {
  const { primary, secondary } = pickPrimaryAndSecondaryProviders(options.providers);
  return {
    id: asPresetId(""),
    name: asNonEmpty(""),
    description: "",
    captainLabel: asNonEmpty(DEFAULT_CAPTAIN_LABEL),
    captainRoleSummary: DEFAULT_CAPTAIN_ROLE_SUMMARY,
    ...(primary ? { captainProviderInstanceId: asNonEmpty(primary.instanceId) } : {}),
    ...(primary?.defaultModelSlug ? { captainModel: asNonEmpty(primary.defaultModelSlug) } : {}),
    captainInstructions: "",
    archivedAt: null,
    members: [
      {
        id: asNonEmpty("dev"),
        label: asNonEmpty("开发"),
        accessMode: "develop",
        delegationRole: "implementation",
        ...(primary ? { providerInstanceId: asNonEmpty(primary.instanceId) } : {}),
        ...(primary?.defaultModelSlug ? { model: asNonEmpty(primary.defaultModelSlug) } : {}),
        isolation: "worktree",
        instructions: "实现功能并运行相关检查和测试。",
      },
      {
        id: asNonEmpty("review"),
        label: asNonEmpty("审查"),
        accessMode: "read-only",
        delegationRole: "review",
        ...(secondary ? { providerInstanceId: asNonEmpty(secondary.instanceId) } : {}),
        ...(secondary?.defaultModelSlug ? { model: asNonEmpty(secondary.defaultModelSlug) } : {}),
        isolation: "shared",
        instructions: "检查正确性、边界情况与代码质量，反馈问题。",
      },
    ],
  };
}

export const LUNA_SQUAD_TEMPLATES: ReadonlyArray<LunaSquadTemplateDefinition> = [
  {
    id: "standard-dev",
    name: "标准研发小队",
    description: "队长规划汇总 + 开发串行改码 + 异构审查把关（默认推荐）",
    buildSeed: (providers) => ({
      ...createDefaultSquadSeed({ providers }),
      name: asNonEmpty("标准研发小队"),
      description: "先规划后开发，完成后独立只读审查质量与边界风险。",
    }),
  },
  {
    id: "dual-review-fix",
    name: "双审隔离修复小队",
    description: "两位只读并行侦察/风控审查，确认根因后由 Worktree 开发修复验证",
    buildSeed: (providers) => {
      const { primary, secondary } = pickPrimaryAndSecondaryProviders(providers);
      return {
        id: asPresetId("dual-review-fix"),
        name: asNonEmpty("双审隔离修复小队"),
        description: "先双视角只读摸底与风险排查，再在独立 Worktree 完成最小修复与回归验证。",
        captainLabel: asNonEmpty(DEFAULT_CAPTAIN_LABEL),
        captainRoleSummary: "汇总代码定位与风险报告，收敛修复边界后再派发实施与验收。",
        ...(primary ? { captainProviderInstanceId: asNonEmpty(primary.instanceId) } : {}),
        ...(primary?.defaultModelSlug
          ? { captainModel: asNonEmpty(primary.defaultModelSlug) }
          : {}),
        captainInstructions: "必须先等待结构调研与风险审查两位只读成员回传结论，再派发隔离修复。",
        archivedAt: null,
        members: [
          {
            id: asNonEmpty("scout"),
            label: asNonEmpty("结构侦察"),
            accessMode: "read-only",
            delegationRole: "research",
            ...(primary ? { providerInstanceId: asNonEmpty(primary.instanceId) } : {}),
            ...(primary?.defaultModelSlug ? { model: asNonEmpty(primary.defaultModelSlug) } : {}),
            isolation: "shared",
            instructions: "定位涉及文件、调用链与数据流，输出关键证据与行号。",
          },
          {
            id: asNonEmpty("risk-review"),
            label: asNonEmpty("风控审查"),
            accessMode: "read-only",
            delegationRole: "review",
            ...(secondary ? { providerInstanceId: asNonEmpty(secondary.instanceId) } : {}),
            ...(secondary?.defaultModelSlug
              ? { model: asNonEmpty(secondary.defaultModelSlug) }
              : {}),
            isolation: "shared",
            instructions: "检查鉴权、并发竞争、空值异常与测试缺口。",
          },
          {
            id: asNonEmpty("fixer"),
            label: asNonEmpty("隔离修复"),
            accessMode: "develop",
            delegationRole: "implementation",
            ...(primary ? { providerInstanceId: asNonEmpty(primary.instanceId) } : {}),
            ...(primary?.defaultModelSlug ? { model: asNonEmpty(primary.defaultModelSlug) } : {}),
            isolation: "worktree",
            instructions: "在隔离 Worktree 内实施最小改动并补充/运行针对性测试。",
          },
        ],
      };
    },
  },
  {
    id: "deep-research",
    name: "多视角深度调研小队",
    description: "多维度源码调研 + 可复现验证闭环，适合复杂排查与技术选型",
    buildSeed: (providers) => {
      const { primary, secondary } = pickPrimaryAndSecondaryProviders(providers);
      return {
        id: asPresetId("deep-research"),
        name: asNonEmpty("多视角深度调研小队"),
        description: "并发拆解架构、历史演进与实操复现验证，输出证据完备的研判结论。",
        captainLabel: asNonEmpty(DEFAULT_CAPTAIN_LABEL),
        captainRoleSummary: "拆解调研子问题并分发成员，交叉核验矛盾证据后输出最终结论。",
        ...(primary ? { captainProviderInstanceId: asNonEmpty(primary.instanceId) } : {}),
        ...(primary?.defaultModelSlug
          ? { captainModel: asNonEmpty(primary.defaultModelSlug) }
          : {}),
        captainInstructions: "要求成员区分直接代码证据与推测，标注不确定处。",
        archivedAt: null,
        members: [
          {
            id: asNonEmpty("arch-scout"),
            label: asNonEmpty("架构梳理"),
            accessMode: "read-only",
            delegationRole: "design",
            ...(primary ? { providerInstanceId: asNonEmpty(primary.instanceId) } : {}),
            ...(primary?.defaultModelSlug ? { model: asNonEmpty(primary.defaultModelSlug) } : {}),
            isolation: "shared",
            instructions: "梳理模块职责、契约边界与依赖方向。",
          },
          {
            id: asNonEmpty("trace-analyst"),
            label: asNonEmpty("链路追踪"),
            accessMode: "read-only",
            delegationRole: "research",
            ...(secondary ? { providerInstanceId: asNonEmpty(secondary.instanceId) } : {}),
            ...(secondary?.defaultModelSlug
              ? { model: asNonEmpty(secondary.defaultModelSlug) }
              : {}),
            isolation: "shared",
            instructions: "追踪关键执行路径、边界故障与性能瓶颈。",
          },
          {
            id: asNonEmpty("repro-tester"),
            label: asNonEmpty("复现验证"),
            accessMode: "develop",
            delegationRole: "test",
            ...(primary ? { providerInstanceId: asNonEmpty(primary.instanceId) } : {}),
            ...(primary?.defaultModelSlug ? { model: asNonEmpty(primary.defaultModelSlug) } : {}),
            isolation: "worktree",
            instructions: "必要时编写最小复现脚本或运行验证命令确认根因。",
          },
        ],
      };
    },
  },
];

export function promoteMemberToCaptain(
  draft: LunaSquadUpsertInput,
  memberIndex: number,
): LunaSquadUpsertInput {
  const promoted = draft.members[memberIndex];
  if (!promoted) return draft;

  const previousCaptainLabel = draft.captainLabel?.trim() || DEFAULT_CAPTAIN_LABEL;
  const previousCaptainSummary = draft.captainRoleSummary?.trim() || DEFAULT_CAPTAIN_ROLE_SUMMARY;

  const demotedMember: LunaSquadMember = {
    id: asNonEmpty(promoted.id),
    label: asNonEmpty(previousCaptainLabel),
    ...(draft.captainAgentPresetId ? { agentPresetId: draft.captainAgentPresetId } : {}),
    accessMode: "read-only",
    delegationRole: "review",
    ...(draft.captainProviderInstanceId
      ? { providerInstanceId: draft.captainProviderInstanceId }
      : {}),
    ...(draft.captainModel ? { model: draft.captainModel } : {}),
    isolation: "shared",
    instructions: previousCaptainSummary,
  };

  const nextMembers = draft.members.map((member, index) =>
    index === memberIndex ? demotedMember : member,
  );

  return {
    ...draft,
    captainLabel: asNonEmpty(promoted.label.trim() || DEFAULT_CAPTAIN_LABEL),
    captainRoleSummary: promoted.instructions.trim() || DEFAULT_CAPTAIN_ROLE_SUMMARY,
    ...(promoted.agentPresetId ? { captainAgentPresetId: promoted.agentPresetId } : {}),
    ...(promoted.agentPresetId ? {} : { captainAgentPresetId: undefined }),
    ...(promoted.providerInstanceId
      ? { captainProviderInstanceId: promoted.providerInstanceId }
      : { captainProviderInstanceId: undefined }),
    ...(promoted.model ? { captainModel: promoted.model } : { captainModel: undefined }),
    members: nextMembers,
  };
}

export function createSquadCopySeed(squad: LunaSquad): LunaSquadUpsertInput {
  return {
    id: asPresetId(""),
    name: asNonEmpty(`${squad.name} 副本`),
    description: squad.description,
    captainLabel: asNonEmpty(squad.captainLabel?.trim() || DEFAULT_CAPTAIN_LABEL),
    captainRoleSummary: squad.captainRoleSummary ?? DEFAULT_CAPTAIN_ROLE_SUMMARY,
    ...(squad.captainAgentPresetId ? { captainAgentPresetId: squad.captainAgentPresetId } : {}),
    ...(squad.captainProviderInstanceId
      ? { captainProviderInstanceId: squad.captainProviderInstanceId }
      : {}),
    ...(squad.captainModel ? { captainModel: squad.captainModel } : {}),
    captainInstructions: squad.captainInstructions,
    archivedAt: null,
    members: squad.members.map((member) => ({ ...member })),
  };
}

export function validateSquadDraft(draft: LunaSquadUpsertInput): string | null {
  if (!draft.name.trim()) {
    return "请填写团队名称。";
  }
  const captainLabel = (draft.captainLabel ?? DEFAULT_CAPTAIN_LABEL).trim();
  if (!captainLabel) {
    return "请填写队长显示名称。";
  }
  const totalCount = 1 + draft.members.length;
  if (totalCount < MIN_SQUAD_TOTAL_MEMBERS) {
    return `团队至少需要 ${MIN_SQUAD_TOTAL_MEMBERS} 名成员（含队长）。`;
  }
  if (totalCount > MAX_SQUAD_TOTAL_MEMBERS) {
    return `团队最多支持 ${MAX_SQUAD_TOTAL_MEMBERS} 名成员（含队长）。`;
  }
  const seenNames = new Set<string>([captainLabel.toLowerCase()]);
  for (const member of draft.members) {
    const trimmed = member.label.trim();
    if (!trimmed) {
      return "请填写每位团队成员的显示名称。";
    }
    const normalized = trimmed.toLowerCase();
    if (seenNames.has(normalized)) {
      return `成员名称「${trimmed}」重复，请调整为不同名字。`;
    }
    seenNames.add(normalized);
  }
  if (!draft.members.some((member) => member.accessMode === "develop")) {
    return "至少需要一名「开发/测试」成员（开发串行执行，只读可并行）。";
  }
  return null;
}
