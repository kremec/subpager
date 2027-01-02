import { z } from "zod";

import { requestOpenAI } from "@/openai";
import instructions from "@/location/instructions.txt" with { type: "text" };

const schema = z.object({
  location: z.string().trim().nullable(),
  initialDispatch: z.boolean(),
});

export async function extractLocation(content: string, key: string) {
  const { location, initialDispatch } = await requestOpenAI({
    key,
    instructions,
    data: { message: content },
    name: "pager_location_source",
    schema,
  });
  return {
    location: location && content.includes(location) ? location : null,
    initialDispatch,
  };
}
