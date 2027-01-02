import { spawn } from "node:child_process";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";

import { errorMessage } from "@/log";
import { PagerLowPass, SAMPLE_RATE } from "@/radio/audio";
import { decoderArgs } from "@/radio/decoder";
import { chunkMs, recordings } from "@/radio/recordings";

function samples(ms: number) {
  return Math.round((ms * SAMPLE_RATE) / 1000);
}

// Check the whole interval before output so a missing recording cannot
// look like a missed decode, or splice unrelated transmissions together.
async function range(from: number, to: number) {
  const parts = [];
  const length = samples(to - from);
  let cursor = 0;
  for (const { start, path } of await recordings()) {
    if (start + chunkMs <= from || start >= to) continue;
    const offset = samples(start - from);
    if (offset > cursor) break;
    const available = Math.floor((await stat(path)).size / 2);
    const next = Math.min(offset + available, length);
    if (next <= cursor) continue;
    parts.push({
      path,
      start: (cursor - offset) * 2,
      end: (next - offset) * 2 - 1,
    });
    cursor = next;
    if (cursor === length) return parts;
  }
  const gap = new Date(from + (cursor * 1000) / SAMPLE_RATE);
  throw new Error(`Missing recording at ${gap.toISOString()}`);
}

async function main() {
  const [begin, end, mode, ...extra] = Bun.argv.slice(2);
  if (
    !begin ||
    !end ||
    (mode !== undefined && mode !== "--raw") ||
    extra.length
  )
    throw new Error(
      "Usage: bun run replay FROM TO [--raw] (ISO timestamps with offset)",
    );
  const from = Temporal.Instant.from(begin).epochMilliseconds;
  const to = Temporal.Instant.from(end).epochMilliseconds;
  if (to <= from) throw new Error("TO must be after FROM");
  const parts = await range(from, to);
  async function* audio() {
    for (const { path, start, end } of parts) {
      yield* createReadStream(path, { start, end });
    }
  }

  if (mode === "--raw") return pipeline(audio(), process.stdout);
  const binary = process.env.MULTIMON_PATH;
  if (!binary || !Bun.which(binary))
    throw new Error("Missing or invalid MULTIMON_PATH");
  const decoder = spawn(binary, decoderArgs, {
    stdio: ["pipe", "inherit", "inherit"],
  });
  const [[code]] = await Promise.all([
    once(decoder, "close"),
    pipeline(audio(), new PagerLowPass(), decoder.stdin),
  ]);
  if (code !== 0) throw new Error(`Decoder exited (${code})`);
}

main().catch((error) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
