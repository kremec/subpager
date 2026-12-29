import { z } from "zod";

import { requestOpenAI } from "@/openai";
import { locationPattern } from "@shared/events";
import instructions from "@/location/instructions.txt" with { type: "text" };

function locationSchema(content: string) {
  const location = z
    .string()
    .trim()
    .refine(
      (text) => text.length > 0 && locationPattern(text).test(content),
      "Expected a complete location from the page",
    );
  return z.object({ location: location.nullable() });
}

export function extractLocation(content: string, key: string) {
  return requestOpenAI({
    key,
    instructions,
    data: { message: content },
    name: "pager_location_source",
    schema: locationSchema(content),
  });
}
