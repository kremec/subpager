import { cert, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

export function openFirestore() {
  const path = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
  if (!path) throw new Error("Missing FIREBASE_SERVICE_ACCOUNT_PATH");
  const credential = cert(path);
  return getFirestore(initializeApp({ credential }));
}
