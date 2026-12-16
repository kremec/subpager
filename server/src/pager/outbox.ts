import { receptionSchema, type Page } from "@/types/pager/page";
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
import type { FirebaseBackend } from "@/firestore/backend";
import { FirebaseInputError } from "@/firestore/events";
import { createErrorReporter, logError } from "@/log";

export class Outbox {
  private report = createErrorReporter("Firestore sync");
  private failures = 0;
  private running?: Promise<void>;
  private retry?: ReturnType<typeof setTimeout>;
  private stopped = false;

  constructor(
    private directory: string,
    private backend: FirebaseBackend,
  ) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(directory)) {
      if (!name.endsWith(".tmp") || !this.read(name)) continue;
      this.sync(join(directory, name));
      renameSync(join(directory, name), join(directory, name.slice(0, -4)));
      this.sync();
    }
  }

  private retain(name: string, message: string) {
    const reason = name.endsWith(".tmp") ? "incomplete" : "rejected";
    const path = join(this.directory, name);
    const retained = `${path}.${reason}`;
    renameSync(path, retained);
    this.sync();
    logError(`Outbox reception retained: ${retained} (${message})`);
  }

  private sync(path = this.directory) {
    const descriptor = openSync(path, "r");
    try {
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
  }

  private read(name: string) {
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
    const timestamp = Date.parse(page.receivedAt);
    const reception = { ...page, sourceId };
    const name = `${String(timestamp).padStart(16, "0")}-${reception.sourceId}.json`;
    const temporary = join(this.directory, `${name}.tmp`);
    const descriptor = openSync(temporary, "wx", 0o600);
    try {
      writeFileSync(descriptor, `${JSON.stringify(reception)}\n`);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    renameSync(temporary, join(this.directory, name));
    this.sync();
    this.upload();
  }

  upload() {
    if (this.stopped || this.retry || this.running) return;
    // Register the upload before checking for work, even at an empty startup.
    this.running = Promise.resolve().then(() => this.drain());
  }

  private async uploadFile(name: string) {
    const reception = this.read(name);
    if (!reception) return;
    try {
      await this.backend.ingest(reception);
      rmSync(join(this.directory, name));
      this.sync();
    } catch (error) {
      if (!(error instanceof FirebaseInputError)) throw error;
      this.retain(name, error.message);
    }
    this.failures = 0;
    this.report(null);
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
      this.report(error instanceof Error ? error.message : String(error));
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
