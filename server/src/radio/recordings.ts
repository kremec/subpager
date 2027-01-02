import * as fs from "node:fs/promises";

import { createErrorReporter, errorMessage } from "@/log";
import { SAMPLE_RATE } from "@/radio/audio";

const directory = "data/recordings";
const chunkMs = 5 * 60_000;
const retentionMs = 48 * 60 * 60_000;
const bytesPerSecond = SAMPLE_RATE * 2;
const chunkBytes = (bytesPerSecond * chunkMs) / 1000;

export function startRecorder() {
  const report = createErrorReporter("Audio recording");
  const cleanup = createErrorReporter("Audio expiry");
  let file: fs.FileHandle | undefined;
  let remaining = 0;
  let pending = Promise.resolve();
  let queued = 0;
  let retryAt = 0;
  let overloaded = false;
  let lastSampleAt = 0;

  async function prune() {
    let failure: string | null = null;
    try {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const cutoff = Date.now() - retentionMs - chunkMs;
      const entries = await fs.readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !/^\d{13}\.raw$/.test(entry.name)) continue;
        if (Number.parseInt(entry.name, 10) > cutoff) continue;
        await fs.unlink(`${directory}/${entry.name}`).catch((error) => {
          failure = errorMessage(error);
        });
      }
    } catch (error) {
      failure = errorMessage(error);
    }
    cleanup(failure);
  }
  void prune();
  const timer = setInterval(prune, chunkMs);

  async function write(pcm: Buffer, time: number, reset: boolean) {
    if (reset) remaining = 0;
    while (pcm.length) {
      if (!file || !remaining) {
        // Timestamp each file independently so tuner drift doesn't accumulate.
        const start = time - Math.round((pcm.length * 1000) / bytesPerSecond);
        await file?.close();
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        const { bavail, bsize } = await fs.statfs(directory);
        // Leave space for the outbox and the operating system.
        if (bavail * bsize < 1024 ** 3) throw new Error("Less than 1 GiB free");
        file = await fs.open(`${directory}/${start}.raw`, "wx", 0o600);
        remaining = chunkBytes;
      }
      const part = pcm.subarray(0, remaining);
      await file.writeFile(part);
      remaining -= part.length;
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
      elapsed > 2000 + (samples.length * 1000) / bytesPerSecond;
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
        await file?.close().catch(() => {});
        file = undefined;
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
      await file?.close();
    },
  };
}
