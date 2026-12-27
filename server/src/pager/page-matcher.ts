import leven from "leven";

import type { PageBody, PagerEvent, Reception } from "@/types/pager/page";

const echoWindowMs = 60_000;

const dayFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Ljubljana",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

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

export type PageMatcher = ReturnType<typeof pageMatcher>;

// Compute the incoming page's signature once, even when Firestore retries.
export function pageMatcher(page: Reception) {
  const receivedTime = Date.parse(page.receivedAt);
  const today = dayFormatter.format(receivedTime);
  // An echo can fall on the other side of local midnight.
  const days = new Set([
    today,
    dayFormatter.format(receivedTime - echoWindowMs),
    dayFormatter.format(receivedTime + echoWindowMs),
  ]);
  const { content, text, key, allowedErrors } = pageSignature(page);

  function isEcho(event: PagerEvent) {
    return event.receptions.some(
      ({ ric, time }) =>
        ric === page.ric &&
        Math.abs(Date.parse(time) - receivedTime) <= echoWindowMs,
    );
  }

  // An event only has receptions from one day.
  function isToday(event: PagerEvent) {
    const firstTime = Date.parse(event.receptions[0]!.time);
    return dayFormatter.format(firstTime) === today;
  }

  function matches(candidate: PageBody) {
    const other = pageSignature(candidate);
    const limit = Math.min(allowedErrors, other.allowedErrors);
    return (
      key === other.key &&
      leven(text, other.text, { maxDistance: limit + 1 }) <= limit
    );
  }

  return {
    key,
    days: [...days],
    receivedTime,
    content,
    isEcho,
    isToday,
    matches,
  };
}
