import {
  type LunaDiscussionCreateFormat,
  type LunaDiscussionRequirements,
} from "@t3tools/contracts";
import { DEFAULT_DISCUSSION_REQUIREMENTS } from "@t3tools/shared/lunaDiscussion";
import { create } from "zustand";

export interface LunaDiscussionDraftMember {
  readonly id: string;
  readonly label: string;
  readonly agentPresetId: string;
  readonly providerInstanceId: string;
  readonly model: string;
}

function createInitialMembers(): Array<LunaDiscussionDraftMember> {
  return [
    {
      id: "member-1",
      label: "架构视角",
      agentPresetId: "",
      providerInstanceId: "",
      model: "",
    },
    {
      id: "member-2",
      label: "审查视角",
      agentPresetId: "",
      providerInstanceId: "",
      model: "",
    },
  ];
}

interface LunaDiscussionDraftState {
  readonly topic: string;
  readonly title: string;
  readonly projectId: string;
  readonly format: LunaDiscussionCreateFormat;
  readonly maxRounds: number;
  readonly requirements: LunaDiscussionRequirements;
  readonly members: Array<LunaDiscussionDraftMember>;
  setTopic: (topic: string) => void;
  setTitle: (title: string) => void;
  setProjectId: (projectId: string) => void;
  setFormat: (format: LunaDiscussionCreateFormat) => void;
  setMaxRounds: (maxRounds: number) => void;
  setRequirements: (requirements: LunaDiscussionRequirements) => void;
  setMembers: (members: Array<LunaDiscussionDraftMember>) => void;
  resetDraft: () => void;
}

export const useLunaDiscussionDraftStore = create<LunaDiscussionDraftState>((set) => ({
  topic: "",
  title: "",
  projectId: "",
  format: "auto",
  maxRounds: 3,
  requirements: DEFAULT_DISCUSSION_REQUIREMENTS,
  members: createInitialMembers(),
  setTopic: (topic) => set({ topic }),
  setTitle: (title) => set({ title }),
  setProjectId: (projectId) => set({ projectId }),
  setFormat: (format) => set({ format }),
  setMaxRounds: (maxRounds) => set({ maxRounds }),
  setRequirements: (requirements) => set({ requirements }),
  setMembers: (members) => set({ members }),
  resetDraft: () =>
    set({
      topic: "",
      title: "",
      format: "auto",
      maxRounds: 3,
      requirements: DEFAULT_DISCUSSION_REQUIREMENTS,
      members: createInitialMembers(),
    }),
}));
