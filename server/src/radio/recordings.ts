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
const retentionMs = 48 * 60 * 60_000;
const bytesPerSecond = SAMPLE_RATE * 2;
const chunkBytes = (bytesPerSecond * chunkMs) / 1000;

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
  let start = 0;
  let size = 0;
  let pending = Promise.resolve();
  let queued = 0;
  let retryAt = 0;
  let discontinuity = true;

  async function prune() {
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const cutoff = Date.now() - retentionMs;
      for (const entry of await recordings()) {
        if (entry.start + chunkMs <= cutoff) await unlink(entry.path);
      }
      cleanup(null);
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
    // Use sample counts across file boundaries. Re-anchor after audio stalls
    // or clock changes so that a gap isn't mistaken for a quiet radio.
    const first = time - Math.round((pcm.length * 1000) / bytesPerSecond);
    if (
      reset ||
      !file ||
      Math.abs(first - start - (size * 1000) / bytesPerSecond) > 1000
    ) {
      await close();
      start = first;
      size = 0;
    }
    while (pcm.length) {
      if (size === chunkBytes) {
        await close();
        start += chunkMs;
        size = 0;
      }
      if (!file) {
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
    if (time < retryAt || !samples.length) return;
    if (queued + samples.length > 10 * bytesPerSecond) {
      discontinuity = true;
      report("Disk writer fell behind");
      return;
    }
    const reset = discontinuity;
    discontinuity = false;
    const pcm = Buffer.from(samples);
    queued += pcm.length;
    pending = pending.then(async () => {
      try {
        if (time < retryAt) return;
        await write(pcm, time, reset);
        report(null);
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
      discontinuity = true;
      return record;
    },
    async stop() {
      clearInterval(timer);
      await pending;
      await close();
    },
  };
}
