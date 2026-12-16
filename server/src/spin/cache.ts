import type { z } from "zod";
import {
  storedSpinEvent,
  storedNotice,
  type StoredSpinEvent,
} from "@/types/spin/cache";
import { mkdir, open, readFile, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { logError } from "@/log";
import { isObject } from "@/validation";

async function readCache<T>(path: string, schema: z.ZodType<T>): Promise<T[]> {
  try {
    const data: unknown = JSON.parse(await readFile(path, "utf8"));
    if (Array.isArray(data)) {
      const entries: T[] = [];
      for (const entry of data) {
        const result = schema.safeParse(entry);
        if (result.success) entries.push(result.data);
        else logError("Skipping invalid SPIN cache entry");
      }
      return entries;
    }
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
  const events = await readCache(path, storedSpinEvent);
  const archived = new Map<string, StoredSpinEvent>();
  for (const event of events) {
    if (!event.municipality && municipalities.has(event.description.trim()))
      event.municipality = event.description.trim();
    archived.set(event.id, event);
  }
  return archived;
}

export function readNotices(path: string) {
  return readCache(path + ".pending", storedNotice);
}
