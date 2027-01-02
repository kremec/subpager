import { SAMPLE_RATE } from "@/radio/audio";
import { chunkBytes, chunkMs, maxSkewMs, recordings } from "@/radio/recordings";

// Export unfiltered PCM. Check coverage before emitting any audio.
const [begin, end, ...extra] = Bun.argv.slice(2);
if (!begin || !end || extra.length)
  throw new Error(
    "Usage: bun scripts/replay.ts FROM TO (ISO timestamps with offset)",
  );
let from = Temporal.Instant.from(begin).epochMilliseconds;
const to = Temporal.Instant.from(end).epochMilliseconds;
if (to <= from) throw new Error("TO must be after FROM");

const files = await recordings();
// A buffered burst can timestamp a rollover late. Only move it back when
// the audio on both sides accounts for the entire interval.
for (const [i, middle] of files.entries()) {
  const before = files[i - 1];
  const after = files[i + 1];
  if (!before || !after || middle.start + chunkMs < from || before.start >= to)
    continue;
  // Ordinary clock drift on the next file isn't evidence of a late start.
  if (middle.start + chunkMs <= after.start + maxSkewMs) continue;
  const samples = Math.floor(Bun.file(before.path).size / 2);
  const boundary = before.start + (samples * 1000) / SAMPLE_RATE;
  if (
    Bun.file(middle.path).size === chunkBytes &&
    Math.abs(after.start - boundary - chunkMs) <= maxSkewMs
  )
    middle.start = boundary;
}

const parts = [];
for (const [i, { start, path }] of files.entries()) {
  if (start > from) break;
  if (start + chunkMs + maxSkewMs <= from) continue;
  const file = Bun.file(path);
  const samples = Math.floor(file.size / 2);
  // A full file ends at the next rollover. Account for small differences
  // between the sample clock and wall time without skipping or repeating PCM.
  const next = files[i + 1]?.start;
  const until =
    file.size === chunkBytes &&
    next &&
    Math.abs(next - start - chunkMs) <= maxSkewMs
      ? next
      : start + (samples * 1000) / SAMPLE_RATE;
  if (until <= from) continue;
  if (next !== undefined && next < until && next < to)
    throw new Error(
      `Overlapping recordings at ${new Date(next).toISOString()}`,
    );
  const offset = (time: number) =>
    2 * Math.round((samples * (time - start)) / (until - start));
  parts.push(file.slice(offset(from), offset(Math.min(to, until))));
  from = Math.min(to, until);
  if (from === to) break;
}
if (from < to)
  throw new Error(`Missing recording at ${new Date(from).toISOString()}`);
for (const part of parts) await Bun.write(Bun.stdout, part);
