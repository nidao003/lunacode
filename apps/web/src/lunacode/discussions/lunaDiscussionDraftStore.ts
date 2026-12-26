import type {
  LunaDiscussionCreateFormat,
  LunaDiscussionRequirements,
} from "@t3tools/contracts/lunaDiscussions";
import { DEFAULT_DRAFT_DISCUSSION_REQUIREMENTS } from "@t3tools/shared/lunaDiscussion";
import { create } from "zustand";

export interface LunaDiscussionDraftMember {
  readonly id: string;
  readonly label: string;
  readonly stance: string;
  readonly agentPresetId: string;
  readonly providerInstanceId: string;
  readonly model: string;
  readonly labelTouched?: boolean;
}

interface LunaDiscussionDraftState {
  readonly topic: string;
  readonly projectId: string;
  readonly format: LunaDiscussionCreateFormat;
  readonly maxRounds: number;
  readonly hostMemberId: string;
  readonly requirements: LunaDiscussionRequirements;
  readonly members: Array<LunaDiscussionDraftMember> | null;
  setTopic: (topic: string) => void;
  setProjectId: (projectId: string) => void;
  setFormat: (format: LunaDiscussionCreateFormat) => void;
  setMaxRounds: (maxRounds: number) => void;
  setHostMemberId: (hostMemberId: string) => void;
  setRequirements: (requirements: LunaDiscussionRequirements) => void;
  setMembers: (members: Array<LunaDiscussionDraftMember> | null) => void;
  resetDraft: () => void;
}

export const useLunaDiscussionDraftStore = create<LunaDiscussionDraftState>((set) => ({
  topic: "",
  projectId: "",
  format: "auto",
  maxRounds: 3,
  hostMemberId: "member-1",
  requirements: DEFAULT_DRAFT_DISCUSSION_REQUIREMENTS,
  members: null,
  setTopic: (topic) => set({ topic }),
  setProjectId: (projectId) => set({ projectId }),
  setFormat: (format) => set({ format }),
  setMaxRounds: (maxRounds) => set({ maxRounds }),
  setHostMemberId: (hostMemberId) => set({ hostMemberId }),
  setRequirements: (requirements) => set({ requirements }),
  setMembers: (members) => set({ members }),
  resetDraft: () =>
    set({
      topic: "",
      format: "auto",
      maxRounds: 3,
      hostMemberId: "member-1",
      requirements: DEFAULT_DRAFT_DISCUSSION_REQUIREMENTS,
      members: null,
    }),
}));
