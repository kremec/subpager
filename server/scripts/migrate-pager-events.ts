import type { SpinEvent } from "../../shared/events";
import { isDeepStrictEqual } from "node:util";
import {
  FieldValue,
  type DocumentData,
  type Firestore,
  type QueryDocumentSnapshot,
} from "firebase-admin/firestore";
import { loadConfig } from "../src/config";
import { FirebaseBackend } from "../src/firebase";
import { normalizeContent, pagerDay } from "../src/pager-group";
import { publicSpinEvent } from "../src/spin/feed";

// Run with receivers stopped. Safe to resume after a partial copy.
export async function migratePagerEvents(db: Firestore, apply: boolean) {
  const [
    messages,
    reports,
    events,
    days,
    users,
    pushes,
    locations,
    matches,
    jobs,
  ] = await Promise.all([
    db.collection("messages").get(),
    db.collection("spinEvents").get(),
    db.collection("pagerEvents").get(),
    db.collection("pagerDays").get(),
    db.collection("users").get(),
    db.collection("pushJobs").where("active", "==", true).get(),
    db.collection("locationJobs").where("active", "==", true).get(),
    db.collection("spinJobs").where("active", "==", true).get(),
    db.collection("eventJobs").get(),
  ]);
  if (
    !locations.empty ||
    matches.docs.some((doc) => doc.get("state") === "ready")
  )
    throw new Error(
      "Finish pending locations and publish ready SPIN results before migrating.",
    );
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
    if (!event.locationAddress || event.locationAddress === event.location)
      delete event.locationAddress;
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
  for (const doc of matches.docs) {
    const job = doc.data();
    for (const field of [
      "attempts",
      "result",
      "reviewAfterPublish",
      "reviewStatus",
    ])
      delete job[field];
    writes.set(`eventJobs/${doc.id}`, { ...job, leaseUntil: 0 });
  }
  for (const [day, eventIds] of byDay)
    writes.set(`pagerDays/${day}`, { eventIds });
  const updates = new Map<QueryDocumentSnapshot, DocumentData>();
  function renameFields(
    doc: QueryDocumentSnapshot,
    fields: Record<string, string>,
  ) {
    const data = { ...doc.data() };
    const patch: DocumentData = {};
    for (const [oldKey, key] of Object.entries(fields)) {
      if (!(oldKey in data)) continue;
      data[key] ??= data[oldKey];
      delete data[oldKey];
      patch[key] = data[key];
      patch[oldKey] = FieldValue.delete();
    }
    if (Object.keys(patch).length) updates.set(doc, patch);
    return data;
  }

  for (const doc of users.docs)
    renameFields(doc, {
      showTestMessages: "showTestEvents",
      showVajaMessages: "showVajaEvents",
      notifyDowntime: "maintainer",
    });
  for (const doc of pushes.docs) renameFields(doc, { messageId: "eventId" });
  for (const doc of [...events.docs, ...days.docs, ...jobs.docs]) {
    const data =
      doc.ref.parent.id === "pagerDays"
        ? renameFields(doc, { messageIds: "eventIds" })
        : doc.data();
    if (!isDeepStrictEqual(writes.get(doc.ref.path), data))
      throw new Error(`Conflicting document: ${doc.ref.path}`);
    writes.delete(doc.ref.path);
  }
  console.log(
    `${messages.size} events, ${linked} linked, ${byDay.size} days, ${matches.size} matches, ${writes.size} to create, ${updates.size} to update`,
  );
  if (!apply || (!writes.size && !updates.size)) return;
  const writer = db.bulkWriter();
  const pending = Array.from(writes, ([path, data]) =>
    writer.create(db.doc(path), data),
  );
  for (const [doc, data] of updates)
    pending.push(
      writer.update(doc.ref, data, { lastUpdateTime: doc.updateTime }),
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
