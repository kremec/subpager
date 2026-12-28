import { cert, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import type { Config } from "@/config";

export function openFirestore({ firebase }: Config) {
  const credential = cert(firebase.serviceAccountPath);
  return getFirestore(initializeApp({ credential }));
}
