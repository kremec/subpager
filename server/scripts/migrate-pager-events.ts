import { EventJobState } from "@/types/pager/event-job";
import type { SpinEvent } from "@shared/events";
import { isDeepStrictEqual } from "node:util";
import {
  FieldValue,
  type DocumentData,
  type Firestore,
  type QueryDocumentSnapshot,
} from "firebase-admin/firestore";
import { JobQueue } from "@/types/job-queue";
import { loadConfig } from "@/config";
import { FirebaseBackend } from "@/firestore/backend";
import { normalizeContent, pageKey, pagerDay } from "@/pager/group";
import { SPIN_MATCHING_HORIZON } from "@/spin";
import { publicSpinEvent } from "@/spin/feed";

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
    db.collection(JobQueue.PUSH).where("active", "==", true).get(),
    db.collection("locationJobs").where("active", "==", true).get(),
    db.collection("spinJobs").where("active", "==", true).get(),
    db.collection(JobQueue.EVENT).get(),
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
  const byDay = new Map<string, { id: string; key: string }[]>();
  let linked = 0;
  for (const doc of messages.docs) {
    const { spinEventId, ...event } = doc.data();
    delete event.spinMatchStatus;
    if (event.content) event.content = normalizeContent(event.content);
    if (event.location) event.location = normalizeContent(event.location);
    delete event.locationAddress;
    const first = event.receptions?.[0];
    if (!event.updatedAt || (!first && !event.deleted))
      throw new Error(`Incomplete message: ${doc.id}`);
    if (first) {
      const day = pagerDay(first.time);
      const entries = byDay.get(day) ?? [];
      entries.push({
        id: doc.id,
        key: pageKey({
          type: event.type,
          function: event.function,
          content: event.content,
        }),
      });
      byDay.set(day, entries);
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
    if (job.state === "pending") job.state = EventJobState.WAITING;
    const latest = writes.get(`pagerEvents/${doc.id}`)?.receptions?.at(-1);
    if (latest) job.expiresAt = Date.parse(latest.time) + SPIN_MATCHING_HORIZON;
    for (const field of [
      "attempts",
      "result",
      "reviewAfterPublish",
      "reviewStatus",
    ])
      delete job[field];
    writes.set(`${JobQueue.EVENT}/${doc.id}`, { ...job, leaseUntil: 0 });
  }
  for (const [day, entries] of byDay)
    writes.set(`pagerDays/${day}`, { entries });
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
  }

  for (const doc of users.docs)
    renameFields(doc, {
      showTestMessages: "showTestEvents",
      showVajaMessages: "showVajaEvents",
      notifyDowntime: "maintainer",
    });
  for (const doc of pushes.docs) renameFields(doc, { messageId: "eventId" });
  for (const doc of [...events.docs, ...days.docs, ...jobs.docs]) {
    // The old receiver's bootstrap marker is not a calendar day.
    if (doc.ref.path === "pagerDays/legacy") continue;
    const expected = writes.get(doc.ref.path);
    const data = doc.data();
    if (doc.ref.parent.id === "pagerDays" && expected && !data.entries) {
      // The old index used insertion order, not document-ID order.
      const ids = data.messageIds ?? data.eventIds;
      const rebuilt = byDay.get(doc.id)!.map(({ id }) => id);
      if (
        !Array.isArray(ids) ||
        !isDeepStrictEqual(ids.toSorted(), rebuilt.sort())
      )
        throw new Error(`Conflicting day: ${doc.id}`);
      updates.set(doc, {
        ...expected,
        messageIds: FieldValue.delete(),
        eventIds: FieldValue.delete(),
      });
    } else if (!isDeepStrictEqual(expected, data))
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
