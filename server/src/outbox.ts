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
import { logError } from "./log";

export function isReceptionId(id: string) {
  return /^(?:[A-Za-z0-9]{20}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.test(
    id,
  );
}

export interface Reception extends Page {
  sourceId: string;
}

export function parseReception(value: unknown): Reception | undefined {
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

interface PendingReception {
  name: string;
  reception: Reception;
}

export class Outbox {
  constructor(readonly directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(directory).filter((name) =>
      name.endsWith(".tmp"),
    )) {
      if (!this.read(name)) continue;
      const descriptor = openSync(join(directory, name), "r");
      try {
        fsyncSync(descriptor);
      } finally {
        closeSync(descriptor);
      }
      renameSync(join(directory, name), join(directory, name.slice(0, -4)));
      this.syncDirectory();
    }
  }

  retain(name: string, error: Error) {
    const reason = name.endsWith(".tmp") ? "incomplete" : "rejected";
    const path = join(this.directory, name);
    const retained = `${path}.${reason}`;
    renameSync(path, retained);
    this.syncDirectory();
    logError(`Outbox reception retained: ${retained} (${error.message})`);
  }

  private syncDirectory() {
    // Windows cannot open directories with Node's file-descriptor API.
    if (process.platform === "win32") return;
    const descriptor = openSync(this.directory, "r");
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
    this.syncDirectory();
    return reception;
  }

  pending(): PendingReception[] {
    return readdirSync(this.directory)
      .filter((name) => name.endsWith(".json"))
      .sort()
      .slice(0, 100)
      .flatMap((name) => {
        const reception = this.read(name);
        return reception ? [{ name, reception }] : [];
      });
  }

  acknowledge(name: string) {
    rmSync(join(this.directory, name));
    this.syncDirectory();
  }
}
