import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { NodeId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

import { useRightPanelStore } from "../rightPanelStore";

interface LunaDelegationFocusState {
  readonly focusedByThreadKey: Readonly<Record<string, NodeId | null>>;
  readonly focusSubagent: (ref: ScopedThreadRef, subagentId: NodeId | null) => void;
  readonly clearFocus: (ref: ScopedThreadRef) => void;
}

export const useLunaDelegationFocusStore = create<LunaDelegationFocusState>()((set) => ({
  focusedByThreadKey: {},
  focusSubagent: (ref, subagentId) => {
    const key = scopedThreadKey(ref);
    set((state) => ({
      focusedByThreadKey: {
        ...state.focusedByThreadKey,
        [key]: subagentId,
      },
    }));
    if (subagentId !== null) {
      useRightPanelStore.getState().setThreadPanelOpen(ref, "inline", true);
    }
  },
  clearFocus: (ref) => {
    const key = scopedThreadKey(ref);
    set((state) => {
      if (!(key in state.focusedByThreadKey)) return state;
      const { [key]: _removed, ...rest } = state.focusedByThreadKey;
      return { focusedByThreadKey: rest };
    });
  },
}));
