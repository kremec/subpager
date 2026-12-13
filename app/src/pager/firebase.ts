import Constants from "expo-constants";

import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  getApp,
  getApps,
  initializeApp,
  type FirebaseOptions,
} from "firebase/app";
import {
  getAuth,
  getReactNativePersistence,
  initializeAuth,
} from "firebase/auth";
import {
  arrayRemove,
  arrayUnion,
  collection,
  doc,
  getFirestore,
  onSnapshot,
  query,
  setDoc,
  Timestamp,
  where,
} from "firebase/firestore";

import type {
  MessageChanges,
  PagerMessage,
  SyncTimestamp,
} from "@/pager/types";
import { t } from "@/translation/use-translation";
import { type Region, regions } from "@shared/message-filters";

export function getFirebase() {
  const config = Constants.expoConfig?.extra
    ?.firebase as FirebaseOptions | null;
  if (!config?.apiKey || !config.projectId || !config.appId)
    throw new Error(t("firebaseNotConfigured"));
  const existing = getApps().length > 0;
  const app = existing ? getApp() : initializeApp(config);
  const auth = existing
    ? getAuth(app)
    : initializeAuth(app, {
        persistence: getReactNativePersistence(AsyncStorage),
      });
  return { auth, database: getFirestore(app) };
}

export function watchMessages(
  since: SyncTimestamp | undefined,
  success: (changes: MessageChanges) => boolean,
  failure: (error: Error) => void,
) {
  const { database } = getFirebase();
  const events = collection(database, "pagerEvents");
  let cursor = since
    ? new Timestamp(since.seconds, since.nanoseconds)
    : new Timestamp(0, 0);
  const feed = since ? query(events, where("updatedAt", ">=", cursor)) : events;
  let first = true;
  return onSnapshot(
    feed,
    { includeMetadataChanges: true },
    (snapshot) => {
      if (snapshot.metadata.fromCache) {
        // Replay the complete query when the server confirms the cached snapshot.
        first = true;
        return;
      }
      const documents = first
        ? snapshot.docs
        : snapshot
            .docChanges()
            .filter((change) => change.type !== "removed")
            .map((change) => change.doc);
      if (!first && !documents.length) return;
      const messages: PagerMessage[] = [];
      const removedIds: string[] = [];
      // The server retains deletion markers so offline devices can catch up.
      for (const item of documents) {
        const data = item.data() as Omit<PagerMessage, "id"> & {
          updatedAt: Timestamp;
          deleted?: boolean;
        };
        if (data.updatedAt > cursor) cursor = data.updatedAt;
        if (data.deleted) removedIds.push(item.id);
        else
          messages.push({
            id: item.id,
            receptions: data.receptions,
            content: data.content,
            location: data.location ?? null,
            spinEvent: data.spinEvent ?? null,
          });
      }
      const { seconds, nanoseconds } = cursor;
      first = !success({
        messages,
        removedIds,
        cursor: { seconds, nanoseconds },
        reset: first && !since,
      });
    },
    failure,
  );
}

export interface PushRegistration {
  expoPushToken: string | null;
  androidPagerRows: boolean;
  iosPagerAlerts: "critical" | "time-sensitive" | null;
}

export async function registerDevice(
  uid: string,
  registration: PushRegistration,
) {
  const { database } = getFirebase();
  // setDoc resolves after server acknowledgement, including when a write starts offline.
  await setDoc(doc(database, "users", uid), registration, { merge: true });
}

export type MessagePreference =
  | "showTestMessages"
  | "showVajaMessages"
  | Region
  | "allRegions";

export async function saveMessagePreference(
  uid: string,
  preference: MessagePreference,
  enabled: boolean,
) {
  const { database } = getFirebase();
  const user = doc(database, "users", uid);
  if (preference === "showTestMessages" || preference === "showVajaMessages")
    return setDoc(user, { [preference]: enabled }, { merge: true });

  const selected = preference === "allRegions" ? regions : [preference];
  const disabledRegions = enabled
    ? arrayRemove(...selected)
    : arrayUnion(...selected);
  return setDoc(user, { disabledRegions }, { merge: true });
}
