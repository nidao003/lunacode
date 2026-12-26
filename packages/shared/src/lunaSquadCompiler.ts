import type {
  LunaAgentPreset,
  LunaSquad,
  LunaSquadMember,
  LunaSquadUpsertInput,
} from "@t3tools/contracts/lunaAgents";
import type {
  FlowAgentNode,
  FlowBotRole,
  FlowEdge,
  FlowNode,
  FlowNodeLayout,
  FlowSpec,
} from "@t3tools/contracts/workflowFlow";

export interface SquadTopologySummary {
  readonly totalMembers: number;
  readonly readOnlyCount: number;
  readonly developCount: number;
  readonly summary: string;
}

export function summarizeSquadTopology(
  squad: Pick<LunaSquadUpsertInput, "members">,
): SquadTopologySummary {
  let readOnlyCount = 0;
  let developCount = 0;
  for (const member of squad.members) {
    if (member.accessMode === "read-only") {
      readOnlyCount += 1;
    } else {
      developCount += 1;
    }
  }
  const parts: string[] = ["1 位只读队长"];
  if (readOnlyCount > 0) {
    parts.push(`${readOnlyCount} 位只读成员并行调研`);
  }
  if (developCount > 0) {
    parts.push(`${developCount} 位开发成员串行/隔离执行`);
  }
  if (readOnlyCount === 0 && developCount === 0) {
    parts.push("暂未配置成员（由队长独立规划）");
  }
  return {
    totalMembers: squad.members.length,
    readOnlyCount,
    developCount,
    summary: parts.join(" → "),
  };
}

function resolveMemberEffectiveConfig(
  member: LunaSquadMember,
  agentsById: ReadonlyMap<string, LunaAgentPreset>,
) {
  const preset = member.agentPresetId ? agentsById.get(member.agentPresetId) : undefined;
  return {
    label: member.label.trim() || preset?.name || member.id,
    accessMode: member.accessMode,
    delegationRole: member.delegationRole ?? preset?.delegationRole ?? "general",
    providerInstanceId: member.providerInstanceId ?? preset?.providerInstanceId,
    model: member.model ?? preset?.model,
    isolation:
      member.isolation ??
      preset?.isolation ??
      (member.accessMode === "read-only" ? "shared" : "worktree"),
    instructions: [preset?.prompt?.trim(), member.instructions.trim()].filter(Boolean).join("\n\n"),
  };
}

export function buildSquadCaptainPrompt(input: {
  readonly squad: Pick<
    LunaSquad,
    | "name"
    | "description"
    | "captainLabel"
    | "captainRoleSummary"
    | "captainAgentPresetId"
    | "captainProviderInstanceId"
    | "captainModel"
    | "captainInstructions"
    | "members"
  >;
  readonly agentsById: ReadonlyMap<string, LunaAgentPreset>;
  readonly userGoal: string;
  readonly projectName?: string | undefined;
  readonly planFirst?: boolean | undefined;
  readonly previousAttempts?:
    | ReadonlyArray<{ readonly attemptNumber: number; readonly reason?: string | undefined }>
    | undefined;
}): string {
  const captainPreset = input.squad.captainAgentPresetId
    ? input.agentsById.get(input.squad.captainAgentPresetId)
    : undefined;
  const captainTitle = input.squad.captainLabel?.trim() || "只读队长";
  const captainSummary = input.squad.captainRoleSummary?.trim();
  const readOnlyMembers: Array<ReturnType<typeof resolveMemberEffectiveConfig>> = [];
  const developMembers: Array<ReturnType<typeof resolveMemberEffectiveConfig>> = [];

  for (const member of input.squad.members) {
    const resolved = resolveMemberEffectiveConfig(member, input.agentsById);
    if (resolved.accessMode === "read-only") {
      readOnlyMembers.push(resolved);
    } else {
      developMembers.push(resolved);
    }
  }

  const lines: string[] = [
    `你正在以团队「${input.squad.name}」的【${captainTitle}（只读Coordinator）】身份协调本次任务。`,
    "重要边界：你本人在只读规划模式（plan / approval-required）下工作，不要亲自直接改写代码，请先调用一次 `orchestrator_capabilities` 核对可用实例与缓存配额，再按下方分工使用原生 `delegate_task` 委派成员协同完成，最后汇总交付给用户。",
  ];

  if (input.planFirst) {
    lines.push(
      "执行策略（先与用户对齐规划）：请先通过只读调研/审查成员或自行只读梳理现状，产出清晰的拆解与执行方案并与用户确认；在用户确认方案前，不要派发带写权限的开发成员改动工作区。",
    );
  }
  if (input.projectName) {
    lines.push(`当前项目：${input.projectName}`);
  }
  if (input.squad.description.trim()) {
    lines.push(`团队定位：${input.squad.description.trim()}`);
  }

  const captainDirective = [
    captainSummary,
    captainPreset?.prompt?.trim(),
    input.squad.captainInstructions.trim(),
  ]
    .filter(Boolean)
    .join("\n\n");
  if (captainDirective) {
    lines.push(`## 队长职责补充\n${captainDirective}`);
  }

  if (input.previousAttempts && input.previousAttempts.length > 0) {
    const attemptLines = input.previousAttempts.map(
      (attempt) =>
        `- 第 ${attempt.attemptNumber} 次尝试${attempt.reason?.trim() ? `：${attempt.reason.trim()}` : "（未填写原因）"}`,
    );
    lines.push(`## 历史重做记录（务必规避此前问题）\n${attemptLines.join("\n")}`);
  }

  const formatMemberLine = (
    member: ReturnType<typeof resolveMemberEffectiveConfig>,
    index: number,
  ) => {
    const target =
      member.providerInstanceId && member.model
        ? `target: ${member.providerInstanceId} / ${member.model}`
        : member.providerInstanceId
          ? `providerInstanceId: ${member.providerInstanceId}`
          : "target: 默认实例";
    const modeDesc =
      member.accessMode === "read-only"
        ? "runtimeMode: approval-required, interactionMode: plan, isolation: shared（严格只读）"
        : `isolation: ${member.isolation}（开发模式）`;
    const note = member.instructions ? `\n   职责说明：${member.instructions}` : "";
    return `${index + 1}. **${member.label}**（role: \`${member.delegationRole}\`, ${target}, ${modeDesc}）${note}`;
  };

  if (readOnlyMembers.length > 0) {
    lines.push(
      `## 第一阶段：并行只读调研与审查（可同时发起 delegate_task）\n${readOnlyMembers
        .map(formatMemberLine)
        .join("\n")}`,
    );
  }
  if (developMembers.length > 0) {
    lines.push(
      `## 第二阶段：串行 / 隔离开发与验证（建议等待前序结果后按序派发，避免写冲突）\n${developMembers
        .map(formatMemberLine)
        .join("\n")}`,
    );
  }

  lines.push(`## 本次核心目标\n${input.userGoal.trim()}`);
  lines.push("完成后请明确给出各成员产物摘要、已验证结果与需要人工确认的风险点。");

  return lines.join("\n\n");
}

function sanitizeFlowSlug(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .slice(0, 48);
  return cleaned.length > 0 && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(cleaned) ? cleaned : fallback;
}

export function compileSquadToFlowSpec(input: {
  readonly squad: Pick<
    LunaSquad,
    | "id"
    | "name"
    | "description"
    | "captainLabel"
    | "captainRoleSummary"
    | "captainAgentPresetId"
    | "captainProviderInstanceId"
    | "captainModel"
    | "captainInstructions"
    | "members"
  >;
  readonly agentsById: ReadonlyMap<string, LunaAgentPreset>;
  readonly projectPath: string;
}): FlowSpec {
  const captainPreset = input.squad.captainAgentPresetId
    ? input.agentsById.get(input.squad.captainAgentPresetId)
    : undefined;
  const project = input.projectPath.trim() || "default-project";
  const flowName = sanitizeFlowSlug(input.squad.id, "squad-flow");

  const bots: Record<string, FlowBotRole> = {
    captain: {
      label: captainPreset?.name
        ? `${input.squad.captainLabel?.trim() || "队长"} · ${captainPreset.name}`
        : input.squad.captainLabel?.trim() || "只读队长",
      runtimeMode: "approval-required",
      interactionMode: "plan",
      workspace: "root",
      ...((input.squad.captainProviderInstanceId ?? captainPreset?.providerInstanceId)
        ? {
            providerInstanceId:
              input.squad.captainProviderInstanceId ?? captainPreset?.providerInstanceId,
          }
        : {}),
      ...((input.squad.captainModel ?? captainPreset?.model)
        ? { model: input.squad.captainModel ?? captainPreset?.model }
        : {}),
      rolePrompt:
        [
          input.squad.captainRoleSummary?.trim(),
          captainPreset?.prompt?.trim(),
          input.squad.captainInstructions.trim(),
        ]
          .filter(Boolean)
          .join("\n\n") || "只读拆解目标并协调团队完成交付。",
    },
  };

  const nodes: Array<FlowNode> = [
    {
      id: "plan_captain",
      kind: "agent",
      label: "队长任务拆解",
      botId: "captain",
      project,
      promptTemplate: "请先只读评估目标并形成执行拆解：\n{{payload.task}}",
    },
  ];
  const edges: Array<FlowEdge> = [];
  const layout: Record<string, FlowNodeLayout> = {
    plan_captain: { x: 80, y: 180 },
  };
  let edgeCounter = 1;
  const pushEdge = (from: string, to: string) => {
    edges.push({ id: `e_${edgeCounter}`, from, to });
    edgeCounter += 1;
  };
  pushEdge("trigger", "plan_captain");

  const readOnlyNodes: Array<FlowAgentNode> = [];
  const developNodes: Array<FlowAgentNode> = [];

  input.squad.members.forEach((member, index) => {
    const resolved = resolveMemberEffectiveConfig(member, input.agentsById);
    const botId = sanitizeFlowSlug(`m_${index + 1}_${member.id}`, `member_${index + 1}`);
    const nodeId = sanitizeFlowSlug(`step_${index + 1}_${member.id}`, `step_${index + 1}`);
    const isReadOnly = resolved.accessMode === "read-only";

    bots[botId] = {
      label: resolved.label,
      runtimeMode: "approval-required",
      interactionMode: isReadOnly ? "plan" : "default",
      workspace: isReadOnly ? "root" : resolved.isolation === "shared" ? "root" : "worktree",
      ...(isReadOnly ? {} : { workspaceBaseRef: "HEAD" }),
      ...(resolved.providerInstanceId ? { providerInstanceId: resolved.providerInstanceId } : {}),
      ...(resolved.model ? { model: resolved.model } : {}),
      ...(resolved.instructions ? { rolePrompt: resolved.instructions } : {}),
    };

    const node: FlowAgentNode = {
      id: nodeId,
      kind: "agent",
      label: resolved.label,
      botId,
      project,
      promptTemplate: isReadOnly
        ? "结合队长拆解执行只读分析/审查：\n目标：{{payload.task}}\n拆解：{{nodes.plan_captain.said}}"
        : "按前序分析结果执行开发或验证：\n目标：{{payload.task}}\n拆解：{{nodes.plan_captain.said}}",
    };

    if (isReadOnly) {
      readOnlyNodes.push(node);
    } else {
      developNodes.push(node);
    }
  });

  let nextColumnX = 380;
  let frontierIds: ReadonlyArray<string> = ["plan_captain"];

  if (readOnlyNodes.length > 0) {
    const startY = 180 - ((readOnlyNodes.length - 1) * 140) / 2;
    readOnlyNodes.forEach((node, idx) => {
      nodes.push(node);
      layout[node.id] = { x: nextColumnX, y: Math.round(startY + idx * 140) };
      pushEdge("plan_captain", node.id);
    });
    frontierIds = readOnlyNodes.map((n) => n.id);
    nextColumnX += 300;
  }

  for (const devNode of developNodes) {
    nodes.push(devNode);
    layout[devNode.id] = { x: nextColumnX, y: 180 };
    for (const prevId of frontierIds) {
      pushEdge(prevId, devNode.id);
    }
    frontierIds = [devNode.id];
    nextColumnX += 300;
  }

  nodes.push({
    id: "done",
    kind: "end",
    label: "团队交付完成",
    outcome: "complete",
    reasonTemplate: `团队 ${input.squad.name} 已完成编排执行`,
  });
  layout.done = { x: nextColumnX, y: 180 };
  for (const prevId of frontierIds) {
    pushEdge(prevId, "done");
  }

  return {
    schemaVersion: 1,
    name: flowName,
    version: 1,
    title: input.squad.name,
    description: input.squad.description || summarizeSquadTopology(input.squad).summary,
    maxHops: 3,
    bots,
    triggers: [{ kind: "manual" }],
    nodes,
    edges,
    layout,
  };
}
