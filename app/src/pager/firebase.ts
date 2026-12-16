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
import type { EventPreference } from "@/types/settings";
import { dispatchRegions } from "@shared/event-filters";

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

export function saveEventPreference(
  uid: string,
  preference: EventPreference,
  enabled: boolean,
) {
  const user = deviceDocument(uid);
  if (preference === "showTestEvents" || preference === "showVajaEvents")
    return setDoc(user, { [preference]: enabled }, { merge: true });

  const selected = preference === "allRegions" ? dispatchRegions : [preference];
  const disabledRegions = enabled
    ? arrayRemove(...selected, "unknown")
    : arrayUnion(...selected);
  return setDoc(user, { disabledRegions }, { merge: true });
}
