import {
  mkdir,
  open,
  readdir,
  statfs,
  unlink,
  type FileHandle,
} from "node:fs/promises";

import { createErrorReporter, errorMessage } from "@/log";
import { SAMPLE_RATE } from "@/radio/audio";

const directory = "data/recordings";
export const chunkMs = 5 * 60_000;
export const maxSkewMs = 2000;
const retentionMs = 48 * 60 * 60_000;
const bytesPerSecond = SAMPLE_RATE * 2;
export const chunkBytes = (bytesPerSecond * chunkMs) / 1000;

export async function recordings() {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && /^\d{13}\.raw$/.test(entry.name))
    .map((entry) => ({
      start: Number.parseInt(entry.name, 10),
      path: `${directory}/${entry.name}`,
    }))
    .sort((a, b) => a.start - b.start);
}

export function startRecorder() {
  const report = createErrorReporter("Audio recording");
  const cleanup = createErrorReporter("Audio expiry");
  let file: FileHandle | undefined;
  let size = 0;
  let pending = Promise.resolve();
  let queued = 0;
  let retryAt = 0;
  let overloaded = false;
  let lastSampleAt = 0;

  async function prune() {
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const cutoff = Date.now() - retentionMs;
      let failure: string | null = null;
      for (const entry of await recordings()) {
        if (entry.start + chunkMs > cutoff) break;
        try {
          await unlink(entry.path);
        } catch (error) {
          failure = errorMessage(error);
        }
      }
      cleanup(failure);
    } catch (error) {
      cleanup(errorMessage(error));
    }
  }
  void prune();
  const timer = setInterval(prune, chunkMs);

  async function close() {
    const previous = file;
    file = undefined;
    await previous?.close();
  }

  async function write(pcm: Buffer, time: number, reset: boolean) {
    if (reset) await close();
    while (pcm.length) {
      if (!file || size === chunkBytes) {
        // Timestamp each file independently so tuner drift doesn't accumulate.
        const start = time - Math.round((pcm.length * 1000) / bytesPerSecond);
        await close();
        size = 0;
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const { bavail, bsize } = await statfs(directory);
        // Leave space for the outbox and the operating system.
        if (bavail * bsize < 1024 ** 3) throw new Error("Less than 1 GiB free");
        file = await open(`${directory}/${start}.raw`, "wx", 0o600);
      }
      const part = pcm.subarray(0, chunkBytes - size);
      await file.writeFile(part);
      size += part.length;
      pcm = pcm.subarray(part.length);
    }
  }

  // Never apply disk backpressure to the live decoder. Drop recording
  // samples on overload and start a new file once storage recovers.
  function record(samples: Buffer) {
    const time = Date.now();
    if (time < retryAt || !samples.length || (overloaded && queued)) return;
    if (queued + samples.length > 10 * bytesPerSecond) {
      overloaded = true;
      report("Disk writer fell behind");
      return;
    }
    const elapsed = time - lastSampleAt;
    const reset =
      overloaded ||
      elapsed < 0 ||
      elapsed > maxSkewMs + (samples.length * 1000) / bytesPerSecond;
    lastSampleAt = time;
    overloaded = false;
    const pcm = Buffer.from(samples);
    queued += pcm.length;
    pending = pending.then(async () => {
      try {
        if (time < retryAt) return;
        await write(pcm, time, reset);
        if (!overloaded) report(null);
      } catch (error) {
        retryAt = Date.now() + 30_000;
        report(errorMessage(error));
        await close().catch(() => {});
      } finally {
        queued -= pcm.length;
      }
    });
  }

  return {
    newSession() {
      lastSampleAt = 0;
      return record;
    },
    async stop() {
      clearInterval(timer);
      await pending;
      await close();
    },
  };
}
