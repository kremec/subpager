import { z } from "zod";

// Don't turn "14A", "14 / 2" or "14 B," into a different address.
const houseNumberSuffix =
  /^(?:-\d|\s*\/\s*[\p{L}\d]|\s*-?\s*\p{L}(?=$|[,.;:)]))/u;

function containsLocation(content: string, location: string) {
  if (!location) return false;
  // A correction may repeat the same text after an earlier partial match.
  let start = -1;
  while ((start = content.indexOf(location, start + 1)) !== -1) {
    const after = content.slice(start + location.length);
    if (/[\p{L}\p{N}]/u.test(content[start - 1] ?? "")) continue;
    if (/^[\p{L}\p{N}/]/u.test(after)) continue;
    if (/\d$/.test(location) && houseNumberSuffix.test(after)) continue;
    return true;
  }
  return false;
}

export function locationSchema(content: string) {
  const location = z
    .string()
    .trim()
    .refine(
      (text) => containsLocation(content, text),
      "Expected a complete location from the page",
    );
  return z.object({ location: location.nullable() });
}
