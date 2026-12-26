import type {
  LunaDiscussionRequirementPreset,
  LunaDiscussionRequirements,
} from "@t3tools/contracts/lunaDiscussions";
import { LUNA_DISCUSSION_PRESET_TEMPLATES } from "@t3tools/shared/lunaDiscussion";

import { type DelegationProviderCandidate } from "../lunaDelegationDialog.logic";
import { type LunaDiscussionDraftMember } from "./lunaDiscussionDraftStore";

export const DISCUSSION_PRESET_DISPLAY_LABELS: Record<LunaDiscussionRequirementPreset, string> = {
  concise: "简洁讨论",
  consensus: "寻求共识",
  critique: "严谨挑刺",
  debate: "辩论对抗",
  brainstorm: "发散脑暴",
};

export function disambiguateMemberLabel(
  baseLabel: string,
  existingLabels: ReadonlyArray<string>,
): string {
  const trimmed = baseLabel.trim() || "成员";
  const taken = new Set(existingLabels.map((label) => label.trim()).filter(Boolean));
  if (!taken.has(trimmed)) return trimmed;
  let suffix = 2;
  while (taken.has(`${trimmed} ${suffix}`)) {
    suffix += 1;
  }
  return `${trimmed} ${suffix}`;
}

export function buildDefaultDraftMembers(
  candidates: ReadonlyArray<DelegationProviderCandidate>,
): Array<LunaDiscussionDraftMember> {
  if (candidates.length === 0) {
    return [
      {
        id: "member-1",
        label: "架构视角",
        stance: "",
        agentPresetId: "",
        providerInstanceId: "",
        model: "",
        labelTouched: false,
      },
      {
        id: "member-2",
        label: "审查视角",
        stance: "",
        agentPresetId: "",
        providerInstanceId: "",
        model: "",
        labelTouched: false,
      },
    ];
  }

  const first = candidates[0]!;
  const second =
    candidates.find((candidate) => candidate.provider.driver !== first.provider.driver) ??
    candidates[1] ??
    first;

  const firstLabel = first.displayName.trim() || "成员 A";
  const secondLabel = disambiguateMemberLabel(second.displayName.trim() || "成员 B", [firstLabel]);

  return [
    {
      id: "member-1",
      label: firstLabel,
      stance: "",
      agentPresetId: "",
      providerInstanceId: first.provider.instanceId,
      model: first.defaultModelSlug,
      labelTouched: false,
    },
    {
      id: "member-2",
      label: secondLabel,
      stance: "",
      agentPresetId: "",
      providerInstanceId: second.provider.instanceId,
      model: second.defaultModelSlug,
      labelTouched: false,
    },
  ];
}

export function buildNextAddedMember(
  existing: ReadonlyArray<LunaDiscussionDraftMember>,
  candidates: ReadonlyArray<DelegationProviderCandidate>,
): LunaDiscussionDraftMember {
  const usedIds = new Set(existing.map((member) => member.id));
  let index = existing.length + 1;
  while (usedIds.has(`member-${index}`)) {
    index += 1;
  }

  const usedInstanceIds = new Set(
    existing.map((member) => member.providerInstanceId).filter(Boolean),
  );
  const chosen =
    candidates.find((candidate) => !usedInstanceIds.has(candidate.provider.instanceId)) ??
    candidates[0];
  const existingLabels = existing.map((member) => member.label);
  const baseLabel = chosen ? chosen.displayName : `成员 ${index}`;

  return {
    id: `member-${index}`,
    label: disambiguateMemberLabel(baseLabel, existingLabels),
    stance: "",
    agentPresetId: "",
    providerInstanceId: chosen ? chosen.provider.instanceId : "",
    model: chosen ? chosen.defaultModelSlug : "",
    labelTouched: false,
  };
}

export function activeRequirementPresetKey(
  requirements: LunaDiscussionRequirements,
): LunaDiscussionRequirementPreset | "custom" | "none" {
  if (requirements.custom === undefined) {
    if (requirements.presets.length === 0) return "none";
    if (requirements.presets.length === 1) return requirements.presets[0]!;
    return "custom";
  }

  if (requirements.custom.trim() === "" && requirements.presets.length === 0) {
    return "none";
  }

  if (
    requirements.presets.length === 1 &&
    requirements.custom === LUNA_DISCUSSION_PRESET_TEMPLATES[requirements.presets[0]!]
  ) {
    return requirements.presets[0]!;
  }

  if (requirements.custom.trim() === "") {
    return "none";
  }

  return "custom";
}

export function summarizeDiscussionSettings(
  maxRounds: number,
  requirements: LunaDiscussionRequirements,
): string {
  const activeKey = activeRequirementPresetKey(requirements);
  let reqSummary = "自定义要求";
  if (activeKey === "none") {
    reqSummary = "无额外要求";
  } else if (activeKey !== "custom") {
    reqSummary = DISCUSSION_PRESET_DISPLAY_LABELS[activeKey];
  }

  const parts = [`最多 ${maxRounds} 轮`, reqSummary];
  if (requirements.anonymousPeerReview) {
    parts.push("匿名互评");
  }
  return parts.join(" · ");
}
