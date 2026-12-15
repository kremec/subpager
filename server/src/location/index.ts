import { isObject } from "../radio/decoder";
import { requestOpenAI } from "../openai";
import instructions from "./instructions.txt" with { type: "text" };

export interface LocationResult {
  location: string | null;
  locationAddress?: string;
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
  if (
    !location ||
    typeof address !== "string" ||
    !address.trim() ||
    !location.includes(address)
  )
    return { location };

  // A corrected address can also be a prefix of an earlier, rejected one.
  const offset = location.indexOf(address);
  for (
    let at = content.indexOf(location);
    at >= 0;
    at = content.indexOf(location, at + 1)
  ) {
    const start = at + offset;
    const after = content.slice(start + address.length);
    if (
      /[\p{L}\p{N}]/u.test(content[start - 1] ?? "") ||
      /^[\p{L}\p{N}/]|^\s*[-/]\s*(?:\d+\p{L}?|\p{L})(?![\p{L}\p{N}])/u.test(
        after,
      ) ||
      (/\d$/.test(address) && /^\s+\p{L}(?=$|[^\p{L}\p{N}])/u.test(after))
    )
      continue;
    return address === location
      ? { location }
      : { location, locationAddress: address };
  }
  if (address === location)
    throw new Error("Location truncates a source word or house number");
  return { location };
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
