import type { PagerReception, SpinEvent } from "@shared/events";

export enum PageType {
  ALPHA = "alpha",
  TONE = "tone",
}

export interface PageBody {
  type: PageType;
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
  spinEvent?: SpinEvent;
  deleted?: true;
}
