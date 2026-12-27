import { cert, initializeApp, type ServiceAccount } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import type { Config } from "@/types/config";

export async function openFirestore(config: Config["firebase"]) {
  const { projectId, serviceAccountPath } = config;
  const account: ServiceAccount & { project_id: string } =
    await Bun.file(serviceAccountPath).json();
  if (account?.project_id !== projectId)
    throw new Error(
      "Firebase service account project does not match projectId",
    );
  return getFirestore(initializeApp({ projectId, credential: cert(account) }));
}
