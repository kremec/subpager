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
  let empty = false;
  const next = () => (empty ? undefined : { at: 0 });
  const timer = schedule("Firestore sync", next, upload);
  timer.wake();

  async function upload() {
    const [name] = readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .sort();
    empty = !name;
    if (!name) return;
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
    empty = false;
    timer.wake();
  }

  return { save, stop: timer.stop };
}
