import { z } from "zod";

import type { Page } from "@/types/pager/page";
import { ric } from "@/types/pager/ric-unit";

export const decoderArgs =
  "-q -c -a POCSAG1200 -t raw -f alpha -C SI --json -".split(" ");

// With "-f alpha" the decoder prints all content as text. Tone pages have none.
const decoderLine = z.object({
  demod_name: z.literal("POCSAG1200"),
  address: ric,
  function: z.int().min(0).max(3),
  alpha: z.string(),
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
    content: value.alpha,
  };
}
