import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { FirebaseInputError } from "@/firestore/events";
import { createErrorReporter, errorMessage, logError } from "@/log";
import { receptionSchema, type Page, type Reception } from "@/types/pager/page";

function writeSynced(path: string, page: Reception) {
  const descriptor = openSync(path, "wx", 0o600);
  try {
    writeFileSync(descriptor, `${JSON.stringify(page)}\n`);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function syncPath(path: string) {
  const descriptor = openSync(path, "r");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export class Outbox {
  private reportError = createErrorReporter("Firestore sync");
  private failures = 0;
  private running?: Promise<void>;
  private retry?: ReturnType<typeof setTimeout>;
  private stopped = false;

  constructor(
    private directory: string,
    private ingest: (page: Reception) => Promise<void>,
  ) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.recoverTemporaryFiles();
  }

  private recoverTemporaryFiles() {
    for (const name of readdirSync(this.directory)) {
      if (!name.endsWith(".tmp") || !this.readOrRetain(name)) continue;
      syncPath(join(this.directory, name));
      this.publish(name.slice(0, -4));
    }
  }

  private publish(name: string) {
    const path = join(this.directory, name);
    renameSync(path + ".tmp", path);
    syncPath(this.directory);
  }

  private retain(name: string, message: string) {
    const reason = name.endsWith(".tmp") ? "incomplete" : "rejected";
    const path = join(this.directory, name);
    const retained = `${path}.${reason}`;
    renameSync(path, retained);
    syncPath(this.directory);
    logError(`Outbox reception retained: ${retained} (${message})`);
  }

  private readOrRetain(name: string) {
    const json = readFileSync(join(this.directory, name), "utf8");
    try {
      return receptionSchema.parse(JSON.parse(json));
    } catch (error) {
      if (error instanceof SyntaxError) return this.retain(name, error.message);
      if (error instanceof z.ZodError)
        return this.retain(name, z.prettifyError(error));
      throw error;
    }
  }

  save(page: Page, sourceId: string) {
    const time = String(Date.parse(page.receivedAt)).padStart(16, "0");
    const name = `${time}-${sourceId}.json`;
    writeSynced(join(this.directory, name + ".tmp"), { ...page, sourceId });
    this.publish(name);
    this.upload();
  }

  upload() {
    if (this.stopped || this.retry || this.running) return;
    // Defer drain so an empty outbox can't clear this.running before we set it.
    this.running = Promise.resolve().then(() => this.drain());
  }

  private async uploadFile(name: string) {
    const reception = this.readOrRetain(name);
    if (!reception) return;
    try {
      await this.ingest(reception);
      rmSync(join(this.directory, name));
      syncPath(this.directory);
    } catch (error) {
      if (!(error instanceof FirebaseInputError)) throw error;
      this.retain(name, error.message);
    }
    this.failures = 0;
    this.reportError(null);
  }

  private async drain() {
    try {
      while (!this.stopped) {
        const names = readdirSync(this.directory)
          .filter((name) => name.endsWith(".json"))
          .sort();
        if (!names.length) return;
        for (const name of names) {
          if (this.stopped) return;
          await this.uploadFile(name);
        }
      }
    } catch (error) {
      if (this.stopped) return;
      this.reportError(errorMessage(error));
      const delay = Math.min(300_000, 15_000 * 2 ** this.failures++);
      this.retry = setTimeout(() => {
        this.retry = undefined;
        this.upload();
      }, delay);
    } finally {
      this.running = undefined;
    }
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    await this.running;
  }
}
