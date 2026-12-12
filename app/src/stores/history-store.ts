import { create } from "zustand";
import { combine } from "zustand/middleware";

import type { PagerMessage, SpinEvent } from "@/pager/types";

interface HistoryState {
  uid: string | null;
  messages: PagerMessage[];
  spinEvents: ReadonlyMap<string, SpinEvent>;
  loading: boolean;
  syncVersion: number;
}

const initialState: HistoryState = {
  uid: null,
  messages: [],
  spinEvents: new Map(),
  loading: false,
  syncVersion: 0,
};

export const useHistoryStore = create(
  combine(initialState, (set, get) => ({
    updateSpinEvent: (id: string, event: SpinEvent | null) => {
      const spinEvents = new Map(get().spinEvents);
      if (event) spinEvents.set(id, event);
      else spinEvents.delete(id);
      set({ spinEvents });
    },
  })),
);
