import {
  FieldPath,
  FieldValue,
  type Firestore,
} from "firebase-admin/firestore";
import type { PagerReception } from "@shared/events";
import { isDeepStrictEqual } from "node:util";
import { unitDetails, type RicUnit } from "@/types/pager/ric-unit";
import { orphanedSpinEvent } from "@/spin/publish";

export async function deleteEvent(db: Firestore, eventId: string) {
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(
      db.collection("pagerEvents").doc(eventId),
    );
    if (!snapshot.exists) throw new Error("Pager event is missing");
    if (snapshot.get("deleted") !== true) {
      const orphan = await orphanedSpinEvent(transaction, snapshot);
      if (orphan) transaction.delete(orphan);
      // Retain only the fields needed to identify echoes.
      const event = snapshot.data()!;
      transaction.set(snapshot.ref, {
        type: event.type,
        function: event.function,
        content: event.content,
        receptions: (event.receptions as PagerReception[]).map(
          ({ ric, time }) => ({ ric, time }),
        ),
        deleted: true,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    transaction.delete(db.collection("eventJobs").doc(eventId));
    transaction.delete(db.collection("pushSessions").doc(eventId));
  });
}

async function ricCatalog(db: Firestore, units?: RicUnit[]) {
  const collection = db.collection("ricUnits");
  const { docs } = await collection.get();
  if (!units)
    return new Map(docs.map((doc) => [doc.id, unitDetails.parse(doc.data())]));

  const existing = new Map(docs.map((doc) => [doc.id, doc]));
  const writer = db.bulkWriter();
  try {
    const writes = [];
    for (const unit of units) {
      const id = String(unit.ric);
      if (!isDeepStrictEqual(existing.get(id)?.data(), unit))
        writes.push(writer.set(collection.doc(id), unit));
      existing.delete(id);
    }
    for (const doc of existing.values()) writes.push(writer.delete(doc.ref));
    await Promise.all(writes);
  } finally {
    await writer.close();
  }
  return new Map(units.map(({ ric, ...details }) => [String(ric), details]));
}

export async function syncRicUnits(db: Firestore, units?: RicUnit[]) {
  const details = await ricCatalog(db, units);
  const pageSize = 100;
  const events = db
    .collection("pagerEvents")
    .orderBy(FieldPath.documentId())
    .limit(pageSize);
  let cursor: string | undefined;
  let updated = 0;
  do {
    const query = cursor ? events.startAfter(cursor) : events;
    const page = await db.runTransaction(async (transaction) => {
      const { docs } = await transaction.get(query);
      let changed = 0;
      for (const event of docs) {
        if (event.get("deleted") === true) continue;
        const receptions = event.get("receptions") as PagerReception[];
        let dirty = false;
        const named = receptions.map(({ unitName, region, ...reception }) => {
          const unit = details.get(String(reception.ric));
          dirty ||= unit?.unitName !== unitName || unit?.region !== region;
          return { ...reception, ...unit };
        });
        if (!dirty) continue;
        transaction.update(event.ref, {
          receptions: named,
          updatedAt: FieldValue.serverTimestamp(),
        });
        changed++;
      }
      return {
        changed,
        next: docs.length === pageSize ? docs.at(-1)?.id : undefined,
      };
    });
    updated += page.changed;
    cursor = page.next;
  } while (cursor);
  return updated;
}
