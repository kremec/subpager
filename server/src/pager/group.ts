import leven from "leven";
import type { PagerReception } from "@shared/events";
import { PageType, type PageBody } from "@/types/pager/page";

export const echoWindowMs = 60_000;

// Callers already matched the page text, type and function.
export function isEcho(
  receptions: PagerReception[],
  reception: PagerReception,
) {
  const time = Date.parse(reception.time);
  return receptions.some(
    (item) =>
      item.ric === reception.ric &&
      Math.abs(Date.parse(item.time) - time) <= echoWindowMs,
  );
}

const dayFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Ljubljana",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function pagerDay(time: string | number) {
  return dayFormatter.format(new Date(time));
}

export function normalizeContent(content: string, lineBreak = "\n") {
  return (
    content
      .replace(/<CR><LF>|<CR>|<LF>|\r\n?|\n/g, lineBreak)
      .trim()
      // oxlint-disable-next-line no-control-regex
      .replace(/(?:<(?:EOT|NUL)>|[\x00\x04])+$/, "")
      .trimEnd()
  );
}

// Allow one decoding error per 50 characters in text pages, at most three.
function comparison(page: PageBody) {
  const text = normalizeContent(page.content)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
  const allowedErrors =
    page.type === PageType.ALPHA
      ? Math.min(3, Math.floor(text.length / 50))
      : 0;

  // Numbers (e.g. house numbers) must match even when letters may differ.
  // Short and numeric pages require the entire normalized text to match.
  const signature = allowedErrors ? text.match(/\d+/g) : text;
  const key = JSON.stringify([page.type, page.function, signature]);
  return { text, key, allowedErrors };
}

// A page is compared with several possible anchors, sometimes across midnight.
export function pageMatcher(page: PageBody) {
  const { text, key, allowedErrors } = comparison(page);
  function matches(anchor: PageBody) {
    const other = comparison(anchor);
    if (key !== other.key) return false;
    if (text === other.text) return true;
    const limit = Math.min(allowedErrors, other.allowedErrors);
    return leven(text, other.text, { maxDistance: limit + 1 }) <= limit;
  }
  return { key, matches };
}
