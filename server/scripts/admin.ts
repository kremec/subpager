import { FieldValue, type Firestore } from "firebase-admin/firestore";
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

async function replaceRicUnits(db: Firestore, units: RicUnit[]) {
  const collection = db.collection("ricUnits");
  const { docs } = await collection.get();
  const stored = new Map(docs.map((doc) => [doc.id, doc]));
  const writer = db.bulkWriter();
  const writes = [];
  for (const unit of units) {
    const id = String(unit.ric);
    if (!isDeepStrictEqual(stored.get(id)?.data(), unit))
      writes.push(writer.set(collection.doc(id), unit));
    stored.delete(id);
  }
  for (const { ref } of stored.values()) writes.push(writer.delete(ref));
  // Closing sends the last writes.
  await Promise.all([...writes, writer.close()]);
}

export async function syncRicUnits(db: Firestore, units?: RicUnit[]) {
  if (units) await replaceRicUnits(db, units);
  const catalog = await db.collection("ricUnits").get();
  const details = new Map(
    catalog.docs.map((doc) => [doc.id, unitDetails.parse(doc.data())]),
  );
  const pageSize = 100;
  let query = db.collection("pagerEvents").limit(pageSize);
  let updated = 0;
  for (;;) {
    const { docs, changed } = await db.runTransaction(async (tx) => {
      const { docs } = await tx.get(query);
      let changed = 0;
      for (const event of docs) {
        if (event.get("deleted") === true) continue;
        const receptions: PagerReception[] = event.get("receptions");
        const named = receptions.map(({ ric, time }) => ({
          ric,
          time,
          ...details.get(String(ric)),
        }));
        if (isDeepStrictEqual(receptions, named)) continue;
        const updatedAt = FieldValue.serverTimestamp();
        tx.update(event.ref, { receptions: named, updatedAt });
        changed++;
      }
      return { docs, changed };
    });
    updated += changed;
    if (docs.length < pageSize) return updated;
    query = query.startAfter(docs.at(-1)!);
  }
}
