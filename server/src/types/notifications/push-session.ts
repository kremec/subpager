import type { Region } from "@shared/event-filters";

export interface PushSession {
  id: string;
  start: number;
  title: string;
  // Each region belongs to the title line at the same index.
  rowRegions: Region[];
  revision: number;
}
