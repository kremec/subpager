import { create } from "zustand";

import type { PagerMessage } from "@/pager/types";

interface HistoryState {
  uid: string | null;
  messages: PagerMessage[];
  loading: boolean;
  syncVersion: number;
}

export const useHistoryStore = create<HistoryState>(() => ({
  uid: null,
  messages: [],
  loading: false,
  syncVersion: 0,
}));
