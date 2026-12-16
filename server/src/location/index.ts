import { requestOpenAI } from "@/openai";
import instructions from "@/location/instructions.txt" with { type: "text" };

// Don't turn "14A", "14 / 2" or "14 B," into a different address.
const houseNumberSuffix =
  /^(?:-\d|\s*\/\s*[\p{L}\d]|\s*-?\s*\p{L}(?=$|[,.;:)]))/u;

function containsLocation(content: string, location: string) {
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

export async function extractLocation(content: string, key: string) {
  const { location } = await requestOpenAI({
    key,
    instructions,
    data: { message: content },
    name: "pager_location_source",
    properties: { location: { type: ["string", "null"] } },
  });
  if (location === null) return { location };
  if (typeof location !== "string" || !location || location.trim() !== location)
    throw new Error("Invalid location result");
  if (!containsLocation(content, location))
    throw new Error(
      "Location must match complete words and house numbers in the source",
    );
  return { location };
}
