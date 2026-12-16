import { PageType, type Reception } from "@/types/pager/page";
import { EventJobState } from "@/types/pager/event-job";
import type { EventTarget } from "@/types/pager/event-target";
import { cert, initializeApp, type ServiceAccount } from "firebase-admin/app";
import {
  FieldValue,
  getFirestore,
  type DocumentSnapshot,
  type DocumentReference,
  type Transaction,
  type Firestore,
} from "firebase-admin/firestore";
import { FirestoreUsers } from "@/firestore/users";
import type { Config } from "@/types/config";
import {
  pagerNotification,
  notificationTtlMs,
} from "@/notifications/pager-notification";
import type { PushSession } from "@/types/notifications/push-session";
import { NotificationBatch } from "@/types/notifications/pager-alert";
import { eventJob, SPIN_MATCHING_HORIZON } from "@/spin";
import { findEvent, saveEvent } from "@/firestore/events";

function scheduleMatching(
  tx: Transaction,
  target: EventTarget,
  ref: DocumentReference,
  job?: DocumentSnapshot,
) {
  const { event, receivedTime, content, batch } = target;
  const expiresAt = receivedTime + SPIN_MATCHING_HORIZON;
  const locating = job?.get("state") === EventJobState.LOCATION;
  if (content && batch === NotificationBatch.NEW && !locating) {
    const state = event.exists ? EventJobState.WAITING : EventJobState.LOCATION;
    tx.set(ref, eventJob(expiresAt, event.get("spinEvent.id"), state));
  } else if (job?.exists && expiresAt > job.get("expiresAt")) {
    // A later unit extends the matching window without interrupting extraction.
    tx.update(ref, { expiresAt, checkedRevision: FieldValue.delete() });
  }
}

export class FirebaseBackend {
  constructor(
    readonly db: Firestore,
    readonly users = new FirestoreUsers(db),
  ) {}

  static async open(config: Config["firebase"]) {
    const account: ServiceAccount & { project_id: string } = await Bun.file(
      config.serviceAccountPath,
    ).json();
    if (account?.project_id !== config.projectId)
      throw new Error(
        "Firebase service account project does not match projectId",
      );
    const app = initializeApp({
      projectId: config.projectId,
      credential: cert(account),
    });
    return new FirebaseBackend(getFirestore(app));
  }

  async ingest(page: Reception) {
    if (page.type === PageType.TONE) return;

    const now = Date.now();
    const alert = await this.db.runTransaction(async (transaction) => {
      const target = await findEvent(this.db, transaction, page);
      if (!target) return;
      const { event, receivedTime, receptions, reception, batch, content } =
        target;
      const eventId = event.id;
      const fresh = receivedTime + notificationTtlMs > now;
      const pushSessionRef = this.db.collection("pushSessions").doc(eventId);
      const jobRef = this.db.collection("eventJobs").doc(eventId);
      const [job, sessionDoc] = event.exists
        ? await transaction.getAll(jobRef, ...(fresh ? [pushSessionRef] : []))
        : [];

      saveEvent(transaction, target, page);
      scheduleMatching(transaction, target, jobRef, job);

      if (!fresh) return;
      return pagerNotification(transaction, pushSessionRef, {
        previous: sessionDoc?.data() as PushSession | undefined,
        batch,
        sourceId: page.sourceId,
        receptions,
        reception,
        body: content,
        now,
      });
    });
    // Firestore may rerun the callback. Only submit the committed result.
    if (alert) this.users.send(alert);
  }
}
