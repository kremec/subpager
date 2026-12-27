import leven from "leven";

import {
  PageType,
  type PageBody,
  type PagerEvent,
  type Reception,
} from "@/types/pager/page";

const echoWindowMs = 60_000;

const dayFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Ljubljana",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function pagerDay(time: string | number) {
  return dayFormatter.format(new Date(time));
}

function normalizeContent(content: string, lineBreak = "\n") {
  return (
    content
      .replace(/<CR><LF>|<CR>|<LF>|\r\n?|\n/g, lineBreak)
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

  // Allow one decoding error per 50 characters in text pages, at most three.
  const allowedErrors =
    page.type === PageType.ALPHA
      ? Math.min(3, Math.floor(text.length / 50))
      : 0;

  // Numbers (e.g. house numbers) must match even when letters may differ.
  // Short and numeric pages require the entire normalized text to match.
  const signature = allowedErrors ? text.match(/\d+/g) : text;
  const key = JSON.stringify([page.type, page.function, signature]);
  return { content, text, key, allowedErrors };
}

export type PageMatcher = ReturnType<typeof pageMatcher>;

// Compute the incoming page's signature once, even when Firestore retries.
export function pageMatcher(page: Reception) {
  const receivedTime = Date.parse(page.receivedAt);
  const day = pagerDay(receivedTime);
  // An echo can fall on the other side of local midnight.
  const days = new Set([
    day,
    pagerDay(receivedTime - echoWindowMs),
    pagerDay(receivedTime + echoWindowMs),
  ]);
  const { content, text, key, allowedErrors } = pageSignature(page);

  function isEcho(event: PagerEvent) {
    return event.receptions.some(
      ({ ric, time }) =>
        ric === page.ric &&
        Math.abs(Date.parse(time) - receivedTime) <= echoWindowMs,
    );
  }

  // Reusing a source ID requires the original body, not a fuzzy match.
  function isReplay(event: PagerEvent) {
    return (
      pagerDay(event.receptions[0]!.time) === day &&
      isEcho(event) &&
      event.function === page.function &&
      event.type === page.type &&
      normalizeContent(event.content, " ") ===
        normalizeContent(page.content, " ")
    );
  }

  function matches(candidate: PageBody) {
    const other = pageSignature(candidate);
    if (key !== other.key) return false;
    if (text === other.text) return true;
    const limit = Math.min(allowedErrors, other.allowedErrors);
    return leven(text, other.text, { maxDistance: limit + 1 }) <= limit;
  }

  return { key, day, days, receivedTime, content, isEcho, isReplay, matches };
}
