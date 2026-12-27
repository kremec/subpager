import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Config } from "@/config";
import { logInfo } from "@/log";
import { BYTES_PER_SECOND, SAMPLE_RATE } from "@/radio/audio";
import type { Page } from "@/types/pager/page";

const audioBytes = (seconds: number) => Math.floor(seconds * SAMPLE_RATE) * 2;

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
  const preBytes = audioBytes(preSeconds);
  const postBytes = audioBytes(postSeconds);
  const maxBytes = audioBytes(Math.max(30, preSeconds + postSeconds));
  let audio = Buffer.alloc(0);
  let calls: Page[] = [];
  let end = 0;
  let writing = Promise.resolve();

  function push(pcm: Buffer) {
    audio = Buffer.concat([audio, pcm]);
    if (audio.length >= end) flush();
    // Between clips, keep only what a new call needs.
    if (!calls.length) audio = audio.subarray(-preBytes);
  }

  function record(call: Page) {
    calls.push(call);
    end = Math.min(audio.length + postBytes, maxBytes);
  }

  async function save(pcm: Buffer, calls: Page[]) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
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
    if (!calls.length) return;
    const pcm = audio.subarray(0, end);
    const recorded = calls;
    calls = [];
    writing = writing
      .then(() => save(pcm, recorded))
      .catch((error) => report(`Clip write failed: ${String(error)}`));
  }

  return {
    push,
    record,
    // The tuner stopped, so later audio does not follow on from this.
    flush() {
      flush();
      audio = Buffer.alloc(0);
    },
    written: () => writing,
  };
}
