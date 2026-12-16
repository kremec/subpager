import type { PagerReception } from "@shared/events";

export interface SpinPager {
  id: string;
  content: string;
  receptions: PagerReception[];
  location?: string | null;
  reviewEventId?: string;
  spinRejectedEventIds?: string[];
}
