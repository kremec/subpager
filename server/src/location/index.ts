import { locationSchema } from "@/types/pager/location";
import { requestOpenAI } from "@/openai";
import instructions from "@/location/instructions.txt" with { type: "text" };

export function extractLocation(content: string, key: string) {
  return requestOpenAI({
    key,
    instructions,
    data: { message: content },
    name: "pager_location_source",
    schema: locationSchema(content),
  });
}
