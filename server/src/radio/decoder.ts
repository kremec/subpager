import { SAMPLE_RATE } from "@/radio/audio";
import type { RadioConfig } from "@/types/config";
import { decoderLine, PageType, type Page } from "@/types/pager/page";

export function rtlFmArgs(config: RadioConfig): string[] {
  return [
    "-d",
    config.device,
    "-f",
    String(config.frequencyHz),
    "-M",
    "fm",
    "-s",
    String(SAMPLE_RATE),
    "-E",
    "dc",
    "-p",
    String(config.ppm),
    ...(config.gain === "auto" ? [] : ["-g", String(config.gain)]),
    "-",
  ];
}

export function multimonArgs(): string[] {
  return [
    "-q",
    "-c",
    "-a",
    "POCSAG1200",
    "-t",
    "raw",
    "-f",
    "alpha",
    "-C",
    "SI",
    "--json",
    "-",
  ];
}

export function parseDecoderLine(
  line: string,
  receivedAt = new Date().toISOString(),
): Page | null {
  let value;
  try {
    value = decoderLine.parse(JSON.parse(line));
  } catch {
    return null;
  }
  const { address: ric, function: fn, alpha, numeric } = value;
  const page = { ric, function: fn, receivedAt };
  if (alpha !== undefined)
    return { ...page, type: PageType.ALPHA, content: alpha };
  if (numeric !== undefined)
    return { ...page, type: PageType.NUMERIC, content: numeric };
  return { ...page, type: PageType.TONE, content: "" };
}
