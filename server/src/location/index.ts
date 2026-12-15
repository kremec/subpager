import { isObject } from "../radio/decoder";
import { requestOpenAI } from "../openai";
import instructions from "./instructions.txt" with { type: "text" };

interface LocationResult {
  location: string | null;
  address: string | null;
}

function validateLocation(value: unknown, content: string): LocationResult {
  if (!isObject(value)) throw new Error("Invalid location result");
  const { location, address } = value;
  if (
    location !== null &&
    (typeof location !== "string" ||
      !location ||
      location.trim() !== location ||
      !content.includes(location))
  )
    throw new Error("Location is not an exact source substring or null");
  if (!location) return { location: null, address: null };
  // Keep the display text even if the optional lookup isn't usable.
  if (
    typeof address !== "string" ||
    !address.trim() ||
    !location.includes(address)
  )
    return { location, address: null };
  const start = content.indexOf(location) + location.indexOf(address);
  const after = content.slice(start + address.length);
  if (
    /[\p{L}\p{N}]/u.test(content[start - 1] ?? "") ||
    /^[\p{L}\p{N}/]|^\s*[-/]\s*(?:\d+\p{L}?|\p{L})(?![\p{L}\p{N}])/u.test(
      after,
    ) ||
    (/\d$/.test(address) && /^\s+\p{L}(?=$|[^\p{L}\p{N}])/u.test(after))
  ) {
    if (address === location)
      throw new Error("Location truncates a source word or house number");
    return { location, address: null };
  }
  return { location, address: address === location ? null : address };
}

export async function extractLocation(content: string, key: string) {
  const result = await requestOpenAI({
    key,
    instructions,
    data: { message: content },
    name: "pager_location_source",
    properties: {
      location: { type: ["string", "null"] },
      address: { type: ["string", "null"] },
    },
  });
  return validateLocation(result, content);
}
