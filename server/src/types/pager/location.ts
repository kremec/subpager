import { z } from "zod";

// Match the literal text at word boundaries, including corrections later in the page.
const wordStart = /(?<![\p{L}\p{N}])/u;
const wordEnd = /(?![\p{L}\p{N}/])/u;
// A separated suffix still belongs to the house number (14 B, 14 / 2).
const numberEnd = /(?!-\d|\s*\/\s*[\p{L}\d]|\s*-?\s*\p{L}(?=$|[,.;:)]))/u;

function containsLocation(content: string, location: string) {
  const end = /\d$/.test(location) ? numberEnd.source : "";
  return new RegExp(
    wordStart.source + RegExp.escape(location) + wordEnd.source + end,
    "u",
  ).test(content);
}

export function locationSchema(content: string) {
  const location = z
    .string()
    .trim()
    .refine(
      (text) => text.length > 0 && containsLocation(content, text),
      "Expected a complete location from the page",
    );
  return z.object({ location: location.nullable() });
}
