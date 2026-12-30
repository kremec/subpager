import { FieldValue } from "firebase-admin/firestore";
import type { PagerReception } from "@shared/events";

import { openFirestore } from "@/firestore";
import { unlinkSpinEvent } from "@/spin/publish";

const [command, arg, label] = Bun.argv.slice(2);
const db = openFirestore();
switch (command) {
  case "member:approve":
  case "member:revoke": {
    if (!arg) throw new Error(`Usage: bun run ${command} DEVICE_UID [LABEL]`);
    const approved = command === "member:approve";
    const name = label?.trim();
    const user = db.collection("users").doc(arg);
    const member = { approved, ...(name && { label: name }) };
    // Updating fails for an unknown device, so a typo can't look revoked.
    if (approved) await user.set(member, { merge: true });
    else await user.update(member);
    console.log(
      `${approved ? "Approved" : "Revoked"} ${arg} for history and notifications.`,
    );
    break;
  }
  case "member:list": {
    const devices = await db.collection("users").get();
    for (const device of devices.docs)
      console.log(
        `${device.id}\t${device.get("label") ?? ""}\t${device.get("approved") === true ? "approved" : "revoked"}\t${device.get("expoPushToken") ? "push enabled" : "push disabled"}`,
      );
    break;
  }
  case "spin:unlink": {
    if (!arg) throw new Error("Usage: bun run spin:unlink EVENT_ID");
    const removed = await unlinkSpinEvent(db, arg);
    console.log(
      removed
        ? "SPIN link removed; recent pager queued for rematching."
        : "Pager has no SPIN link.",
    );
    break;
  }
  case "event:delete":
    if (!arg) throw new Error("Usage: bun run event:delete EVENT_ID");
    await deleteEvent(arg);
    console.log("Pager deleted; its deletion will sync to cached phones.");
    break;
  default:
    throw new Error("Unknown command. Run bun run to list commands.");
}
await db.terminate();

async function deleteEvent(eventId: string) {
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(
      db.collection("pagerEvents").doc(eventId),
    );
    if (!snapshot.exists) throw new Error("Pager event is missing");
    if (snapshot.get("deleted") !== true) {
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
