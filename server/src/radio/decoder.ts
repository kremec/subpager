import { z } from "zod";

import { PageType, type Page } from "@/types/pager/page";
import { ric } from "@/types/pager/ric-unit";

// With "-f alpha" the decoder prints all content as text. Tone pages have none.
const decoderLine = z.object({
  demod_name: z.literal("POCSAG1200"),
  address: ric,
  function: z.int().min(0).max(3),
  alpha: z.string().optional(),
});

export function parseDecoderLine(line: string): Page | undefined {
  let value;
  try {
    value = decoderLine.parse(JSON.parse(line));
  } catch {
    return;
  }
  return {
    ric: value.address,
    function: value.function,
    receivedAt: new Date().toISOString(),
    type: value.alpha === undefined ? PageType.TONE : PageType.ALPHA,
    content: value.alpha ?? "",
  };
}
