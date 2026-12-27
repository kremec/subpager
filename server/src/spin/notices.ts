import { SPIN_MATCHING_HORIZON } from "@/pager/event-job";
import { readCache, writeCache } from "@/spin/cache";
import {
  storedNotice,
  type NoticeResult,
  type SpinNotice,
} from "@/types/spin/cache";

const briefRetryLimit = 2;
const noticeDelay = 1000;
export const retryDelay = 300_000;

export class SpinNotices {
  private pending = new Map<string, SpinNotice>();

  constructor(private path: string) {}

  add(id: string) {
    const now = Date.now();
    const due = Math.min(
      this.pending.get(id)?.due ?? Infinity,
      now + noticeDelay,
    );
    this.pending.set(id, {
      due,
      attempts: 0,
      expiresAt: now + SPIN_MATCHING_HORIZON,
    });
  }

  nextDue() {
    let next = Infinity;
    for (const { due } of this.pending.values()) next = Math.min(next, due);
    return next;
  }

  due(completed: ReadonlyMap<string, SpinNotice>) {
    const now = Date.now();
    const due = [];
    for (const [id, notice] of this.pending)
      if (notice.due <= now && completed.get(id) !== notice)
        due.push([id, notice] as const);
    return due;
  }

  deferDue(until: number) {
    for (const notice of this.pending.values())
      if (notice.due <= Date.now()) notice.due = until;
  }

  retry(notice: SpinNotice, result: NoticeResult) {
    // Empty details get brief retries. Failed requests retry until expiry.
    const exhausted = result === "empty" && notice.attempts >= briefRetryLimit;
    if (result === "available" || exhausted || notice.expiresAt <= Date.now())
      return false;
    notice.attempts++;
    notice.due =
      Date.now() + (notice.attempts <= briefRetryLimit ? 5000 : retryDelay);
    return true;
  }

  async removeCompleted(completed: ReadonlyMap<string, SpinNotice>) {
    if (!completed.size) return;
    // A newer notice for the same ID may have arrived during the fetch.
    for (const [id, notice] of completed)
      if (this.pending.get(id) === notice) this.pending.delete(id);
    await this.save();
  }

  async syncWithDisk() {
    const saved = await readCache(this.path, storedNotice);
    for (const { id, expiresAt } of saved) {
      if (expiresAt <= Date.now() || this.pending.has(id)) continue;
      // Recheck immediately, without restarting the brief retry window.
      this.pending.set(id, {
        expiresAt,
        due: Date.now(),
        attempts: briefRetryLimit + 1,
      });
    }
    if (this.pending.size) await this.save();
  }

  save() {
    return writeCache(
      this.path,
      [...this.pending].map(([id, { expiresAt }]) => ({ id, expiresAt })),
    );
  }
}
