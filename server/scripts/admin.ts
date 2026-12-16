import {
  FieldPath,
  FieldValue,
  type Firestore,
} from "firebase-admin/firestore";
import type { PagerReception } from "../../shared/events";
import type { Region } from "../../shared/event-filters";
import { unitDetails } from "../src/firebase";
import { orphanedSpinEvent } from "../src/spin";

export interface RicUnit {
  ric: number;
  unitName: string;
  region?: Region;
}

export async function deleteEvent(db: Firestore, eventId: string) {
  await db.runTransaction(async (transaction) => {
    const [snapshot, pushes] = await Promise.all([
      transaction.get(db.collection("pagerEvents").doc(eventId)),
      transaction.get(db.collection("pushJobs").where("active", "==", true)),
    ]);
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
    for (const push of pushes.docs)
      if (push.get("eventId") === eventId) transaction.delete(push.ref);
  });
}

export async function syncRicUnits(db: Firestore, units: RicUnit[]) {
  const collection = db.collection("ricUnits");
  const existing = await collection.get();
  const ids = new Set(units.map((unit) => String(unit.ric)));
  const writer = db.bulkWriter();
  try {
    await Promise.all([
      ...units.map((unit) =>
        writer.set(collection.doc(String(unit.ric)), unit),
      ),
      ...existing.docs
        .filter((doc) => !ids.has(doc.id))
        .map((doc) => writer.delete(doc.ref)),
    ]);
  } finally {
    await writer.close();
  }
  return refreshEventUnitNames(db);
}

export async function refreshEventUnitNames(db: Firestore) {
  const units = await db.collection("ricUnits").get();
  const details = new Map(
    units.docs.map((unit) => [unit.id, unitDetails(unit)]),
  );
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
