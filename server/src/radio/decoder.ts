export interface Page {
  receivedAt: string;
  ric: number;
  function: number;
  type: "alpha" | "numeric" | "tone";
  content: string;
}

export interface RadioConfig {
  frequencyHz: number;
  device: string;
  gain: number | "auto";
  ppm: number;
  rtlFmPath: string;
  multimonPath: string;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isRic(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 2097151
  );
}

export function isPageFunction(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 3
  );
}

export function rtlFmArgs(config: RadioConfig): string[] {
  return [
    "-d",
    config.device,
    "-f",
    String(config.frequencyHz),
    "-M",
    "fm",
    "-s",
    "22050",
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
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObject(value)) return null;
  const { demod_name, address, function: fn, alpha, numeric } = value;
  if (demod_name !== "POCSAG1200" || !isRic(address) || !isPageFunction(fn))
    return null;
  const page = { ric: address, function: fn, receivedAt };
  if (typeof alpha === "string")
    return { ...page, type: "alpha", content: alpha };
  if (typeof numeric === "string")
    return { ...page, type: "numeric", content: numeric };
  return { ...page, type: "tone", content: "" };
}
