import { EventJobState } from "@/types/pager/event-job";
import { legacyRegion } from "@scripts/legacy-regions";
import { unitDetails } from "@/types/pager/ric-unit";
import type { SpinEvent, PagerReception } from "@shared/events";
import { isDeepStrictEqual } from "node:util";
import {
  FieldValue,
  type DocumentData,
  type Firestore,
  type QueryDocumentSnapshot,
} from "firebase-admin/firestore";
import { loadConfig } from "@/config";
import { FirebaseBackend } from "@/firestore/backend";
import { normalizeContent, pageKey, pagerDay } from "@/pager/group";
import { SPIN_MATCHING_HORIZON } from "@/spin";
import { publicSpinEvent } from "@/spin/feed";

// Run with receivers stopped. Safe to resume after a partial copy.
export async function migratePagerEvents(db: Firestore, apply: boolean) {
  const [
    units,
    messages,
    reports,
    events,
    days,
    users,
    locations,
    matches,
    jobs,
  ] = await Promise.all([
    db.collection("ricUnits").get(),
    db.collection("messages").get(),
    db.collection("spinEvents").get(),
    db.collection("pagerEvents").get(),
    db.collection("pagerDays").get(),
    db.collection("users").get(),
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
  const updates = new Map<QueryDocumentSnapshot, DocumentData>();
  const directory = new Map(
    units.docs.map((doc) => {
      const { unitName, region } = doc.data();
      const details = unitDetails.parse({
        unitName,
        region: region ?? legacyRegion(unitName),
      });
      if (region == null) updates.set(doc, { region: details.region });
      return [doc.id, details];
    }),
  );
  const unassigned = [...directory.values()].filter(
    (unit) => unit.region === "unknown",
  ).length;
  console.log(`${directory.size} RIC mappings, ${unassigned} unassigned`);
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
    if (!event.deleted) {
      event.receptions = event.receptions.map((row: PagerReception) => ({
        ...row,
        ...directory.get(String(row.ric)),
      }));
    }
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
    writes.set(`eventJobs/${doc.id}`, { ...job, leaseUntil: 0 });
  }
  for (const [day, entries] of byDay)
    writes.set(`pagerDays/${day}`, { entries });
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
