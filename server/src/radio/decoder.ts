import { decoderLine, PageType, type Page } from "@/types/pager/page";

export function parseDecoderLine(line: string): Page | null {
  let value;
  try {
    value = decoderLine.parse(JSON.parse(line));
  } catch {
    return null;
  }
  const { address: ric, function: fn, alpha, numeric } = value;
  const page = { ric, function: fn, receivedAt: new Date().toISOString() };
  if (alpha !== undefined)
    return { ...page, type: PageType.ALPHA, content: alpha };
  if (numeric !== undefined)
    return { ...page, type: PageType.NUMERIC, content: numeric };
  return { ...page, type: PageType.TONE, content: "" };
}
