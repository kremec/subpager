import type { SessionTiming } from "@/types/notifications/push-notification";
import type { PagerReception, SpinEvent } from "@shared/events";

interface PageBody {
  function: number;
  content: string;
}

export interface Page extends PageBody {
  ric: number;
  receivedAt: string;
}

export interface Reception extends Page {
  sourceId: string;
}

export interface PagerEvent extends PageBody {
  receptions: PagerReception[];
  session?: SessionTiming & { calls: string[] };
  spinEvent?: SpinEvent;
}
