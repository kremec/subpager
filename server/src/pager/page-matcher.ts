import leven from "leven";

import type { PageBody, PagerEvent, Reception } from "@/types/pager/page";

export const echoWindowMs = 60_000;

export interface DayEntry {
  id: string;
  key: string;
  // Missing on short pages, whose key holds the text, and on older entries.
  length?: number;
}

const day = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Ljubljana",
}).format;

function normalizeContent(content: string) {
  return (
    content
      .replace(/<CR><LF>|<CR>|<LF>|\r\n?|\n/g, "\n")
      .trim()
      // oxlint-disable-next-line no-control-regex
      .replace(/(?:<(?:EOT|NUL)>|[\x00\x04])+$/, "")
      .trimEnd()
  );
}

function pageSignature(page: PageBody) {
  const content = normalizeContent(page.content);
  const text = content
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();

  // Allow one decoding error per 50 characters, at most three.
  const allowedErrors = Math.min(3, Math.floor(text.length / 50));

  // Numbers (e.g. house numbers) must match even when letters may differ.
  // Short pages require the entire normalized text to match.
  const signature = allowedErrors ? text.match(/\d+/g) : text;
  const key = JSON.stringify([page.type, page.function, signature]);
  return { content, text, key, allowedErrors };
}

// Compute the incoming page's signature once, even when Firestore retries.
export function pageMatcher(page: Reception) {
  const receivedTime = Date.parse(page.receivedAt);
  const today = day(receivedTime);
  // An echo can fall on the other side of local midnight.
  const days = new Set([
    today,
    day(receivedTime - echoWindowMs),
    day(receivedTime + echoWindowMs),
  ]);
  const { content, text, key, allowedErrors } = pageSignature(page);
  // Measure the stored content because findEvent normalizes it again.
  const entry = allowedErrors
    ? { key, length: pageSignature({ ...page, content }).text.length }
    : { key };

  // Skip events whose length alone puts them beyond the allowed errors.
  function mayMatch({ key: otherKey, length = text.length }: DayEntry) {
    return key === otherKey && Math.abs(length - text.length) <= allowedErrors;
  }

  function isEcho(event: PagerEvent) {
    return event.receptions.some(
      ({ ric, time }) =>
        ric === page.ric &&
        Math.abs(Date.parse(time) - receivedTime) <= echoWindowMs,
    );
  }

  // The earliest match owns the text. Deleted events and adjacent dates
  // suppress echoes but cannot gain rows.
  function findEvent(events: (PagerEvent & { id: string })[]) {
    let first;
    for (const event of events) {
      const other = pageSignature(event);
      if (key !== other.key) continue;
      const limit = Math.min(allowedErrors, other.allowedErrors);
      if (leven(text, other.text, { maxDistance: limit + 1 }) > limit) continue;
      if (isEcho(event)) return "echo";
      const time = event.receptions[0]!.time;
      if (event.deleted || day(Date.parse(time)) !== today) continue;
      if (!first || time < first.receptions[0]!.time) first = event;
    }
    return first;
  }

  return { entry, days: [...days], receivedTime, content, mayMatch, findEvent };
}
