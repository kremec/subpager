import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream";

import { PagerLowPass } from "@/radio/audio";
import { multimonArgs, parseDecoderLine, rtlFmArgs } from "@/radio/decoder";
import type { RadioConfig } from "@/types/config";
import type { Page } from "@/types/pager/page";

const RTL_STARTUP_LINE =
  /^(?:Found \d+ device\(s\):|\s+\d+: .+|Using device \d+: .+|Found .+ tuner|Tuner gain set to (?:automatic|[-\d.]+ dB)\.|Tuned to \d+ Hz\.|Oversampling (?:input|output) by: \d+x\.|Buffer size: [\d.]+ms|Exact sample rate is: [\d.]+ Hz|Sampling at \d+ S\/s\.|Output at \d+ Hz\.)$/;

async function terminate(child?: ChildProcessWithoutNullStreams) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => resolve()),
  );
  const timeout = setTimeout(() => child.kill("SIGKILL"), 2_000);
  child.kill();
  await closed;
  clearTimeout(timeout);
}

interface SessionHandlers {
  onReady: () => void;
  onAudio: (pcm: Buffer) => void;
  onCall: (page: Page) => void;
  onEnd: () => void;
  diagnostic: (message: string) => void;
}

// Runs until shutdown or failure. Both abort the session and reject after cleanup.
export async function runDecoderSession(
  radio: RadioConfig,
  shutdown: AbortSignal,
  handlers: SessionHandlers,
) {
  const { onReady, onAudio, onCall, onEnd, diagnostic } = handlers;
  const session = new AbortController();
  const stop = () => session.abort();
  const fail = (reason: string) => session.abort(new Error(reason));

  const watch = (name: string, child: ChildProcessWithoutNullStreams) => {
    child.on("error", (error) => fail(`${name}: ${error.message}`));
    child.on("close", (code, signal) =>
      fail(`${name} exited (${code ?? signal})`),
    );
    createInterface({ input: child.stderr }).on("line", (line) => {
      if (!line.trim() || (name === "rtl_fm" && RTL_STARTUP_LINE.test(line)))
        return;
      diagnostic(`${name}: ${line.slice(0, 2000)}`);
    });
  };

  const decoder = spawn(radio.multimonPath, multimonArgs());
  let tuner: ChildProcessWithoutNullStreams | undefined;
  shutdown.addEventListener("abort", stop, { once: true });
  const watchdog = setTimeout(
    () => fail("Receiver audio stalled: no PCM samples received"),
    30_000,
  );

  try {
    tuner = spawn(radio.rtlFmPath, rtlFmArgs(radio));
    watch("multimon-ng", decoder);
    watch("rtl_fm", tuner);
    await Promise.all([once(decoder, "spawn"), once(tuner, "spawn")]);
    session.signal.throwIfAborted();

    const audio = new PagerLowPass();
    audio.on("data", (pcm: Buffer) => {
      if (session.signal.aborted || !pcm.length) return;
      watchdog.refresh();
      onAudio(pcm);
    });
    pipeline(tuner.stdout, audio, decoder.stdin, (error) => {
      if (!error || session.signal.aborted) return;
      // The input pipe can break before the final decoded lines arrive.
      // Let the decoder's close event end the session after stdout drains.
      diagnostic("Receiver audio: " + error.message);
      void terminate(decoder);
    });
    createInterface({ input: decoder.stdout }).on("line", (line) => {
      if (session.signal.aborted) return;
      const call = parseDecoderLine(line);
      if (!call) return;
      onCall(call);
    });

    onReady();
    if (!session.signal.aborted) await once(session.signal, "abort");
    session.signal.throwIfAborted();
  } finally {
    session.abort();
    clearTimeout(watchdog);
    shutdown.removeEventListener("abort", stop);
    onEnd();
    await Promise.all([terminate(tuner), terminate(decoder)]);
  }
}
