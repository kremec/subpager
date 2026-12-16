import type { Region } from "@shared/event-filters";

export interface PushSession {
  id: string;
  start: number;
  title: string;
  rowRegions: Region[];
  revision: number;
}
