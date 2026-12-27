import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import type { z } from "zod";

import { errorMessage, logError } from "@/log";

export function syncPath(path: string, content?: string) {
  const descriptor = openSync(path, content === undefined ? "r" : "w", 0o600);
  try {
    if (content !== undefined) writeFileSync(descriptor, content);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

// Survives a crash at any point. Omit the value to finish an interrupted write.
export function writeJson(path: string, value?: unknown) {
  const temporary = `${path}.tmp`;
  syncPath(
    temporary,
    value === undefined ? value : JSON.stringify(value) + "\n",
  );
  renameSync(temporary, path);
  syncPath(dirname(path));
}

export function readCache<T>(path: string, schema: z.ZodType<T>): T[] {
  try {
    const entries: unknown[] = JSON.parse(readFileSync(path, "utf8"));
    return entries.flatMap((entry) => schema.safeParse(entry).data ?? []);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      logError(`Ignoring cache ${path}: ${errorMessage(error)}`);
    return [];
  }
}
