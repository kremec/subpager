import { createHash } from "node:crypto";
import type { PagerReception } from "@shared/events";
import type { Reception } from "@/types/pager/page";

const echoWindowMs = 60_000;

function day(time: number) {
  return Temporal.Instant.fromEpochMilliseconds(time)
    .toZonedDateTimeISO("Europe/Ljubljana")
    .toPlainDate()
    .toString();
}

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

function normalizeSignature(content: string) {
  return (
    content
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toUpperCase()
      // Ignore dispatch separators, but keep e.g. 12-14, 1,5 and 12/1 distinct.
      .replace(/,(?=\s)|(?<=\s)-(?=\s)|\.$/g, "")
      .replace(/\s+/g, " ")
      .trim()
  );
}

// Compute the incoming page's signature once, even when Firestore retries.
export function pageMatcher(page: Reception) {
  const receivedTime = Date.parse(page.receivedAt);
  // An echo can fall on the other side of local midnight.
  const days = new Set([
    day(receivedTime),
    day(receivedTime - echoWindowMs),
    day(receivedTime + echoWindowMs),
  ]);
  const content = normalizeContent(page.content);
  const text = normalizeSignature(content);
  // All receivers must address the same document, even on a concurrent first call.
  const ids = [...days].map((date) =>
    createHash("sha256")
      .update(JSON.stringify([date, page.function, text]))
      .digest("hex"),
  );

  function isEcho({ ric, time }: PagerReception) {
    return (
      ric === page.ric &&
      Math.abs(Date.parse(time) - receivedTime) <= echoWindowMs
    );
  }

  return { ids, receivedTime, content, isEcho };
}
