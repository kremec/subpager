import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { ZodError } from "zod";

import { FirebaseInputError } from "@/firestore/events";
import { logError } from "@/log";
import { schedule } from "@/schedule";
import { syncPath } from "@/storage";
import { receptionSchema, type Page, type Reception } from "@/types/pager/page";

export function startOutbox(
  directory: string,
  ingest: (page: Reception) => Promise<void>,
) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const timer = schedule("Firestore sync", next, upload);
  timer.wake();

  function next() {
    const [name] = readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .sort();
    if (name) return { name, at: 0 };
  }

  async function upload({ name }: { name: string }) {
    const path = join(directory, name);
    try {
      const json = readFileSync(path, "utf8");
      await ingest(receptionSchema.parse(JSON.parse(json)));
      rmSync(path);
    } catch (error) {
      const invalid =
        error instanceof SyntaxError ||
        error instanceof ZodError ||
        error instanceof FirebaseInputError;
      if (!invalid) throw error;
      // Keep a torn or conflicting file for inspection.
      renameSync(path, path + ".rejected");
      logError(`Outbox reception rejected: ${path} (${error.message})`);
    }
  }

  // A page is safe once its file and directory entry are on disk.
  function save(page: Page, sourceId: string) {
    const time = String(Date.parse(page.receivedAt)).padStart(16, "0");
    const name = `${time}-${sourceId}.json`;
    syncPath(join(directory, name), JSON.stringify({ ...page, sourceId }));
    syncPath(directory);
    timer.wake();
  }

  return { save, stop: timer.stop };
}
