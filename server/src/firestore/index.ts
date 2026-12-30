import { cert, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

export function openFirestore() {
  const credential = cert(
    process.env.FIREBASE_SERVICE_ACCOUNT_PATH ??
      "./receiver-service-account.json",
  );
  return getFirestore(initializeApp({ credential }));
}
