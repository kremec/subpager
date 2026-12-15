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
  doc,
  getFirestore,
  setDoc,
} from "firebase/firestore";

import { t } from "@/translation/use-translation";
import type { PushRegistration } from "@/types/connection";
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

export function deviceDocument(uid: string) {
  return doc(getFirebase().database, "users", uid);
}

export function registerDevice(uid: string, registration: PushRegistration) {
  return setDoc(deviceDocument(uid), registration, { merge: true });
}

export type MessagePreference =
  | "showTestMessages"
  | "showVajaMessages"
  | Region
  | "allRegions";

export function saveMessagePreference(
  uid: string,
  preference: MessagePreference,
  enabled: boolean,
) {
  const user = deviceDocument(uid);
  if (preference === "showTestMessages" || preference === "showVajaMessages")
    return setDoc(user, { [preference]: enabled }, { merge: true });

  const selected = preference === "allRegions" ? regions : [preference];
  const disabledRegions = enabled
    ? arrayRemove(...selected)
    : arrayUnion(...selected);
  return setDoc(user, { disabledRegions }, { merge: true });
}
