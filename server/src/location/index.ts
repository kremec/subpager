import { isObject } from "../radio/decoder";
import { requestOpenAI } from "../openai";
import instructions from "./instructions.txt" with { type: "text" };

export interface LocationResult {
  location: string | null;
}

function validateLocation(value: unknown, content: string): LocationResult {
  if (!isObject(value)) throw new Error("Invalid location result");
  const { location } = value;
  if (
    location !== null &&
    (typeof location !== "string" ||
      !location ||
      location.trim() !== location ||
      !content.includes(location))
  )
    throw new Error("Location is not an exact source substring or null");
  if (!location) return { location };

  // A corrected address can also be a prefix of an earlier, rejected one.
  for (
    let at = content.indexOf(location);
    at >= 0;
    at = content.indexOf(location, at + 1)
  ) {
    const after = content.slice(at + location.length);
    if (
      /[\p{L}\p{N}]/u.test(content[at - 1] ?? "") ||
      /^[\p{L}\p{N}/]|^\s*[-/]\s*(?:\d+\p{L}?|\p{L})(?![\p{L}\p{N}])/u.test(
        after,
      ) ||
      (/\d$/.test(location) && /^\s+\p{L}(?=$|[^\p{L}\p{N}])/u.test(after))
    )
      continue;
    return { location };
  }
  throw new Error("Location truncates a source word or house number");
}

export async function extractLocation(content: string, key: string) {
  const result = await requestOpenAI({
    key,
    instructions,
    data: { message: content },
    name: "pager_location_source",
    properties: {
      location: { type: ["string", "null"] },
    },
  });
  return validateLocation(result, content);
}
