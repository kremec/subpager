import { mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Config } from "@/types/config";
import { logInfo } from "@/log";
import { BYTES_PER_SECOND, SAMPLE_RATE } from "@/radio/audio";
import type { Page } from "@/types/pager/page";

const size = (chunks: Buffer[]) =>
  chunks.reduce((bytes, chunk) => bytes + chunk.length, 0);

function wavHeader(pcmBytes: number) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(pcmBytes + 36, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(BYTES_PER_SECOND, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcmBytes, 40);
  return header;
}

/** Save the audio around decoded calls. Nearby calls share a clip. */
export function recordClips(config: Config, report: (error: string) => void) {
  const { directory, preSeconds, postSeconds } = config.clips;
  const preBytes = preSeconds * BYTES_PER_SECOND;
  const postBytes = postSeconds * BYTES_PER_SECOND;
  const maxBytes = Math.max(30 * BYTES_PER_SECOND, preBytes + postBytes);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  let recent: Buffer[] = [];
  let clip: { chunks: Buffer[]; calls: Page[]; remaining: number } | undefined;
  let writing = Promise.resolve();

  function push(pcm: Buffer) {
    recent.push(pcm);
    while (size(recent.slice(1)) >= preBytes) recent.shift();
    if (!clip) return;
    clip.chunks.push(pcm);
    clip.remaining -= pcm.length;
    if (clip.remaining <= 0 || size(clip.chunks) >= maxBytes) flush();
  }

  function record(call: Page) {
    clip ??= { chunks: [...recent], calls: [], remaining: 0 };
    clip.calls.push(call);
    clip.remaining = postBytes;
  }

  async function save(chunks: Buffer[], calls: Page[]) {
    const pcm = Buffer.concat(chunks);
    const time = calls[0]!.receivedAt.replace(/[:.]/g, "-");
    const path = join(directory, `subpager-decoded-${time}.wav`);
    const mode = 0o600;
    await writeFile(path, Buffer.concat([wavHeader(pcm.length), pcm]), {
      mode,
    });
    await writeFile(
      `${path}.json`,
      JSON.stringify({ calls, radio: config.radio }),
      { mode },
    );
    logInfo(`Saved decoded clip: ${path}`);
  }

  function flush() {
    if (clip) {
      const { chunks, calls } = clip;
      writing = writing
        .then(() => save(chunks, calls))
        .catch((error) => report(`Clip write failed: ${String(error)}`));
    }
    clip = undefined;
  }

  return {
    push,
    record,
    // The tuner stopped, so later audio does not follow on from this.
    flush() {
      flush();
      recent = [];
    },
    written: () => writing,
  };
}
