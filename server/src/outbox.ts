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
import { isObject, isRic, type Page } from "./radio/decoder";
import { FirebaseInputError, type FirebaseBackend } from "./firebase";
import { createErrorReporter, logError } from "./log";

function isReceptionId(id: string) {
  return /^(?:[A-Za-z0-9]{20}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.test(
    id,
  );
}

export interface Reception extends Page {
  sourceId: string;
}

function parseReception(value: unknown): Reception | undefined {
  if (!isObject(value)) return;
  const { sourceId, receivedAt, ric, function: fn, type, content } = value;
  if (
    typeof sourceId !== "string" ||
    !isReceptionId(sourceId) ||
    typeof receivedAt !== "string" ||
    !Number.isFinite(Date.parse(receivedAt)) ||
    !isRic(ric) ||
    typeof fn !== "number" ||
    !Number.isInteger(fn) ||
    fn < 0 ||
    fn > 3 ||
    (type !== "alpha" && type !== "numeric" && type !== "tone") ||
    typeof content !== "string"
  )
    return;
  return { sourceId, receivedAt, ric, function: fn, type, content };
}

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

  private retain(name: string, error: Error) {
    const reason = name.endsWith(".tmp") ? "incomplete" : "rejected";
    const path = join(this.directory, name);
    const retained = `${path}.${reason}`;
    renameSync(path, retained);
    this.sync();
    logError(`Outbox reception retained: ${retained} (${error.message})`);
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
      const reception = parseReception(JSON.parse(json));
      if (!reception) throw new TypeError("Invalid outbox reception");
      return reception;
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof TypeError))
        throw error;
      this.retain(name, error);
    }
  }

  save(page: Page, sourceId: string): Reception {
    if (!isReceptionId(sourceId)) throw new Error("Invalid reception ID");
    const timestamp = Date.parse(page.receivedAt);
    if (!Number.isFinite(timestamp) || timestamp < 0)
      throw new Error("Invalid reception timestamp");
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
    return reception;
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
      this.retain(name, error);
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
