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
  orderBy,
  query,
  setDoc,
  Timestamp,
  where,
} from "firebase/firestore";

import type {
  CachedSync,
  MessageChanges,
  PagerMessage,
  SpinEvent,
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
  sync: CachedSync,
  success: (changes: MessageChanges) => boolean,
  failure: (error: Error) => void,
) {
  const { database } = getFirebase();
  let first = true;
  let cursor = sync.cursor;
  const confirmedIds = new Set<string>();
  return onSnapshot(
    sync.initialized
      ? query(
          collection(database, "messages"),
          where(
            "updatedAt",
            ">=",
            new Timestamp(cursor.seconds, cursor.nanoseconds),
          ),
          orderBy("updatedAt"),
        )
      : collection(database, "messages"),
    { includeMetadataChanges: true },
    (snapshot) => {
      if (snapshot.metadata.fromCache) {
        // docChanges compares against cached snapshots too. Replay their confirmed result.
        first = true;
        return;
      }
      const changes = snapshot.docChanges();
      const documents = first
        ? snapshot.docs
        : changes
            .filter((change) => change.type !== "removed")
            .map((change) => change.doc);
      const deletedIds: string[] = [];
      const messages = documents.flatMap((item) => {
        const data = item.data() as Omit<PagerMessage, "id" | "receptions"> & {
          receptions?: PagerMessage["receptions"];
          ric: number;
          receivedAt: string;
          updatedAt?: SyncTimestamp;
          deleted?: boolean;
        };
        const { updatedAt, deleted } = data;
        if (
          updatedAt &&
          (updatedAt.seconds > cursor.seconds ||
            (updatedAt.seconds === cursor.seconds &&
              updatedAt.nanoseconds > cursor.nanoseconds))
        )
          cursor = {
            seconds: updatedAt.seconds,
            nanoseconds: updatedAt.nanoseconds,
          };
        if (deleted === true) {
          deletedIds.push(item.id);
          return [];
        }
        return [
          {
            id: item.id,
            receptions: data.receptions ?? [
              { ric: data.ric, time: data.receivedAt },
            ],
            function: data.function,
            type: data.type,
            content: data.content,
            ...(data.location !== undefined && { location: data.location }),
            ...(data.spinEventId !== undefined && {
              spinEventId: data.spinEventId,
            }),
            ...(data.spinMatchStatus !== undefined && {
              spinMatchStatus: data.spinMatchStatus,
            }),
          },
        ];
      });
      const presentIds = first
        ? new Set(documents.map((item) => item.id))
        : null;
      const removedIds = [
        ...new Set([
          ...deletedIds,
          ...(presentIds
            ? [...confirmedIds].filter((id) => !presentIds.has(id))
            : changes
                .filter((change) => change.type === "removed")
                .map((change) => change.doc.id)),
        ]),
      ];
      if (first || messages.length || removedIds.length) {
        if (
          !success({
            messages,
            removedIds,
            cursor,
            reset: first && !sync.initialized,
          })
        ) {
          first = true;
          return;
        }
        // Keep failed removals in this set so the next replay retries them.
        for (const id of removedIds) confirmedIds.delete(id);
        for (const message of messages) confirmedIds.add(message.id);
      }
      first = false;
    },
    failure,
  );
}

export interface PushRegistration {
  expoPushToken: string | null;
  androidPagerRows: boolean;
}

export async function registerDevice(
  uid: string,
  expoPushToken: string | null,
  androidPagerRows?: boolean,
) {
  const { database } = getFirebase();
  // setDoc resolves after server acknowledgement, including when a write starts offline.
  await setDoc(
    doc(database, "users", uid),
    {
      expoPushToken,
      ...(androidPagerRows === undefined ? {} : { androidPagerRows }),
    },
    { merge: true },
  );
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

export function watchSpinEvent(
  id: string,
  success: (event: SpinEvent | null) => void,
  failure: (error: Error) => void,
) {
  const { database } = getFirebase();
  return onSnapshot(
    doc(database, "spinEvents", id),
    { includeMetadataChanges: true },
    (snapshot) => {
      if (snapshot.metadata.fromCache) return;
      const data = snapshot.data() as Omit<SpinEvent, "id"> | undefined;
      success(data ? { ...data, id: snapshot.id } : null);
    },
    failure,
  );
}
