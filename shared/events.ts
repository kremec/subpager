import type { Region } from "./event-filters";

// Match the complete destination, including a separated suffix like 14 B or 14 / 2.
const wordStart = /(?<![\p{L}\p{N}])/u;
const wordEnd = /(?![\p{L}\p{N}/])/u;
const numberEnd =
  /(?!-\d|\s*\/\s*[\p{L}\d]|\s*(?:-\s*)?\p{L}\s*(?:$|[,.;:)–—-]))/u;

export function locationPattern(text: string) {
  const literal = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const suffix = /\d$/.test(text) ? numberEnd.source : "";
  return new RegExp(wordStart.source + literal + wordEnd.source + suffix, "u");
}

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
