import { setTimeout as delay } from "node:timers/promises";

import { createErrorReporter, errorMessage, logInfo } from "@/log";
import { ClipRecorder } from "@/radio/clip";
import { runDecoderSession } from "@/radio/decoder-session";
import { RadioStatus, type RadioState } from "@/types/radio/radio-state";
import type { ReceiverOptions } from "@/types/radio/receiver-options";

export class RadioReceiver {
  private shutdown = new AbortController();
  private running?: Promise<void>;
  private reportError = createErrorReporter("Receiver");
  private diagnostic = createErrorReporter("Radio diagnostic");
  private clips?: ClipRecorder;
  private state: RadioState = {
    state: RadioStatus.STOPPED,
    error: null,
    lastAudioAt: null,
    restartCount: 0,
  };

  constructor(private readonly options: ReceiverOptions) {
    if (options.clips.enabled)
      this.clips = new ClipRecorder(options, this.diagnostic);
  }

  status(): RadioState {
    return { ...this.state };
  }

  start() {
    const started = Promise.withResolvers<void>();
    this.running = this.supervise(started).catch(started.reject);
    return started.promise;
  }

  private async supervise(started: PromiseWithResolvers<void>) {
    const { signal } = this.shutdown;
    let initial = true;

    while (!signal.aborted) {
      await this.options
        .recoverUsb?.()
        .catch((error) => this.diagnostic("USB recovery: " + String(error)));
      if (signal.aborted) break;

      this.state.state = RadioStatus.STARTING;
      this.state.error = null;
      this.state.lastAudioAt = null;
      try {
        await runDecoderSession(this.options.radio, signal, {
          diagnostic: this.diagnostic,
          onReady: () => {
            this.state.state = RadioStatus.RUNNING;
            initial = false;
            started.resolve();
          },
          onAudio: (pcm) => this.audio(pcm),
          onCall: (page) => {
            this.clips?.record(page);
            this.options.onCall(page);
          },
          onEnd: () => this.clips?.reset(this.state.lastAudioAt),
        });
      } catch (error) {
        if (signal.aborted) break;
        // The caller handles startup failures. Only retry a running receiver.
        if (initial) throw error;
        await this.waitForRestart(error);
      }
    }
    started.resolve();
  }

  private async waitForRestart(error: unknown) {
    this.state.state = RadioStatus.RESTARTING;
    this.state.error = errorMessage(error);
    this.reportError(this.state.error);

    this.state.restartCount++;
    const retryMs = Math.min(30_000, 1000 * 2 ** this.state.restartCount);
    const { signal } = this.shutdown;
    await delay(retryMs, undefined, { signal }).catch(() => {});
  }

  private audio(pcm: Buffer): void {
    const firstAudio = this.state.lastAudioAt === null;
    this.state.lastAudioAt = new Date().toISOString();
    if (firstAudio) {
      this.state.restartCount = 0;
      this.reportError(null);
      logInfo(`Receiver PCM resumed: ${this.state.lastAudioAt}`);
    }
    this.clips?.push(pcm, this.state.lastAudioAt);
  }

  async stop() {
    this.shutdown.abort();
    await this.running;
    await this.clips?.drain();
    this.state.state = RadioStatus.STOPPED;
  }
}
