import type { Region } from "./message-filters";

export interface PagerReception {
  ric: number;
  time: string;
  unitName?: string;
  region?: Region;
}

export interface SpinEvent {
  id: string;
  title: string;
  description: string;
  eventAt: string;
  municipality?: string;
  category?: string;
  reportedAtLocal?: string;
  latitude?: number;
  longitude?: number;
}
