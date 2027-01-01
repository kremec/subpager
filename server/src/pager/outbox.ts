import {
  closeSync,
  fsyncSync,
  openSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { errorMessage, logError } from "@/log";
import { schedule } from "@/schedule";
import type { Page, Reception } from "@/types/pager/page";

const directory = "data/outbox";

function syncPath(path: string, content?: string) {
  const descriptor = openSync(path, content === undefined ? "r" : "w", 0o600);
  try {
    if (content !== undefined) writeFileSync(descriptor, content);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export function startOutbox(ingest: (page: Reception) => Promise<void>) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  let empty = false;
  let backlog: string[] = [];
  const next = () => (empty ? undefined : { at: 0 });
  const timer = schedule("Firestore sync", next, upload);
  timer.wake();

  async function upload() {
    // Drain one sorted listing oldest first. Recheck disk after the last file.
    if (!backlog.length)
      backlog = readdirSync(directory)
        .filter((name) => name.endsWith(".json"))
        .sort()
        .reverse();
    const name = backlog.pop();
    empty = !name;
    if (!name) return;
    try {
      await uploadFile(name);
    } catch (error) {
      backlog = [];
      throw error;
    }
  }

  async function uploadFile(name: string) {
    const path = join(directory, name);
    const json = readFileSync(path, "utf8");
    let page: Reception;
    try {
      page = JSON.parse(json);
    } catch (error) {
      // A crash while saving can tear a file. Keep it for inspection.
      renameSync(path, path + ".rejected");
      logError(`Outbox reception rejected: ${path} (${errorMessage(error)})`);
      return;
    }
    await ingest(page);
    rmSync(path);
  }

  // A page is safe once its file and directory entry are on disk.
  function save(page: Page, sourceId: string) {
    const time = String(Date.parse(page.receivedAt)).padStart(16, "0");
    const name = `${time}-${sourceId}.json`;
    syncPath(join(directory, name), JSON.stringify({ ...page, sourceId }));
    syncPath(directory);
    // A new page can sort before the rest of an in-flight batch.
    backlog = [];
    empty = false;
    timer.wake();
  }

  return { save, stop: timer.stop };
}
