import type { SpinEvent } from "../../shared/pager-event";
import { isDeepStrictEqual } from "node:util";
import type { DocumentData, Firestore } from "firebase-admin/firestore";
import { loadConfig } from "../src/config";
import { FirebaseBackend } from "../src/firebase";
import { normalizeContent, pagerDay } from "../src/pager-group";
import { publicSpinEvent } from "../src/spin/feed";

// Run with receivers stopped. Re-running after a partial copy only creates missing documents.
export async function migratePagerEvents(db: Firestore, apply: boolean) {
  const [messages, reports, events, days] = await Promise.all([
    db.collection("messages").get(),
    db.collection("spinEvents").get(),
    db.collection("pagerEvents").get(),
    db.collection("pagerDays").get(),
  ]);
  const spin = new Map(
    reports.docs.map((doc) => [
      doc.id,
      publicSpinEvent({ ...doc.data(), id: doc.id } as SpinEvent),
    ]),
  );
  const writes = new Map<string, DocumentData>();
  const byDay = new Map<string, string[]>();
  let linked = 0;
  for (const doc of messages.docs) {
    const { spinEventId, ...event } = doc.data();
    delete event.spinMatchStatus;
    if (event.content) event.content = normalizeContent(event.content);
    if (event.location) event.location = normalizeContent(event.location);
    if (event.locationAddress)
      event.locationAddress = normalizeContent(event.locationAddress);
    const first = event.receptions?.[0];
    if (!event.updatedAt || (!first && !event.deleted))
      throw new Error(`Incomplete message: ${doc.id}`);
    if (first) {
      const day = pagerDay(first.time);
      const ids = byDay.get(day) ?? [];
      ids.push(doc.id);
      byDay.set(day, ids);
    }
    if (spinEventId && !event.deleted) {
      const report = spin.get(spinEventId);
      if (!report) throw new Error(`Missing SPIN report: ${spinEventId}`);
      event.spinEvent = report;
      linked++;
    }
    writes.set(`pagerEvents/${doc.id}`, event);
  }
  for (const [day, messageIds] of byDay)
    writes.set(`pagerDays/${day}`, { messageIds });
  for (const doc of [...events.docs, ...days.docs]) {
    if (!isDeepStrictEqual(writes.get(doc.ref.path), doc.data()))
      throw new Error(`Conflicting document: ${doc.ref.path}`);
    writes.delete(doc.ref.path);
  }
  console.log(
    `${messages.size} events, ${linked} linked, ${byDay.size} days, ${writes.size} to create`,
  );
  if (!apply || !writes.size) return;
  const writer = db.bulkWriter();
  const pending = Array.from(writes, ([path, data]) =>
    writer.create(db.doc(path), data),
  );
  await Promise.all([...pending, writer.close()]);
}

if (import.meta.main) {
  const { db } = await FirebaseBackend.open((await loadConfig()).firebase);
  try {
    await migratePagerEvents(db, Bun.argv[2] === "--apply");
  } finally {
    await db.terminate();
  }
}
