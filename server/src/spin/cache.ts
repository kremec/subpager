import type { z } from "zod";
import { mkdir, open, readFile, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { logError } from "@/log";
import { isObject } from "@/validation";

export async function readCache<T>(
  path: string,
  schema: z.ZodType<T>,
): Promise<T[]> {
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
