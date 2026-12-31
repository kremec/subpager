import type { PageBody, PagerEvent, Reception } from "@/types/pager/page";

const echoWindowMs = 60_000;

export interface DayEntry {
  id: string;
  signature?: string;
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

function pageSignature({ type, function: fn, content }: PageBody) {
  const text = content
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    // Ignore dispatch separators, but keep e.g. 12-14, 1,5 and 12/1 distinct.
    .replace(/,(?=\s)|(?<=\s)-(?=\s)|\.$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return JSON.stringify([type, fn, text]);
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
  const content = normalizeContent(page.content);
  const entry = { signature: pageSignature({ ...page, content }) };

  // Entries written before the switch to exact matching need the saved text.
  function mayMatch({ signature }: DayEntry) {
    return signature === undefined || signature === entry.signature;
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
      if (pageSignature(event) !== entry.signature) continue;
      if (isEcho(event)) return "echo";
      const time = event.receptions[0]!.time;
      if (event.deleted || day(Date.parse(time)) !== today) continue;
      if (!first || time < first.receptions[0]!.time) first = event;
    }
    return first;
  }

  return { entry, days: [...days], receivedTime, content, mayMatch, findEvent };
}
