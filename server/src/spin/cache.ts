import type { SpinEvent } from "../../../shared/events";
import { mkdir, open, readFile, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { logError } from "../log";
import { isObject } from "../radio/decoder";

export interface StoredSpinEvent extends SpinEvent {
  nextDetailAt: number;
  rssRevision?: string;
  observedAt?: number;
  descriptionAt?: number;
}

async function readCache<T>(path: string): Promise<T[]> {
  try {
    const data: unknown = JSON.parse(await readFile(path, "utf8"));
    if (Array.isArray(data)) return data;
  } catch (error) {
    if (isObject(error) && error.code === "ENOENT") return [];
    if (!(error instanceof SyntaxError)) throw error;
  }
  logError("Ignoring invalid SPIN cache: " + path);
  return [];
}

export async function writeCache(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.tmp`;
  const file = await open(temporary, "w", 0o600);
  try {
    await file.writeFile(`${JSON.stringify(value)}\n`);
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temporary, path);
}

export async function readEvents(path: string, municipalities: Set<string>) {
  const events = await readCache<StoredSpinEvent>(path);
  const archived = new Map<string, StoredSpinEvent>();
  for (const event of events) {
    if (
      !event ||
      typeof event.id !== "string" ||
      !/^\d+$/.test(event.id) ||
      typeof event.title !== "string" ||
      typeof event.description !== "string" ||
      typeof event.eventAt !== "string" ||
      !Number.isFinite(Date.parse(event.eventAt)) ||
      !Number.isFinite(event.nextDetailAt)
    ) {
      logError("Skipping invalid SPIN cache entry");
      continue;
    }
    if (!event.municipality && municipalities.has(event.description.trim()))
      event.municipality = event.description.trim();
    archived.set(event.id, event);
  }
  return archived;
}

export async function readNotices(path: string) {
  const pending = await readCache<{ id: string; expiresAt: number }>(
    path + ".pending",
  );
  return pending.filter(
    (entry) =>
      typeof entry?.id === "string" &&
      /^[1-9]\d*$/.test(entry.id) &&
      Number.isFinite(entry.expiresAt),
  );
}
