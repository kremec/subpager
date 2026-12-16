import { showsContent } from "@shared/event-filters";
import type { FirestoreUsers } from "@/firestore/users";
import type { ClaimedPush } from "@/types/notifications/push-job";
import {
  PushState,
  type PushPhase,
  type PushRecipient,
} from "@/types/notifications/push-recipient";
import type { ExpoResult } from "@/types/notifications/expo-result";

function message(
  job: ClaimedPush,
  recipient: PushRecipient,
  users: FirestoreUsers,
) {
  const base = {
    to: recipient.expoPushToken,
    priority: "high",
    ttl: Math.max(1, Math.ceil((job.expiresAt - Date.now()) / 1000)),
  };
  const { eventId, pagerSessionId, pagerRevision, body } = job;
  const { disabledRegions, androidPagerRows, iosPagerAlerts } =
    users.pagerSettings(recipient);
  const rows = job.session ?? job;
  const title = rows.title
    .split("\n")
    .filter(
      (_, i) =>
        !rows.rowRegions || !disabledRegions.includes(rows.rowRegions[i]!),
    )
    .join("\n");
  if (!pagerSessionId || !pagerRevision) {
    return {
      ...base,
      title,
      body,
      sound: "default",
      channelId: "pager-alerts",
      data: job.kind === "downtime" ? { kind: "downtime" } : { eventId },
    };
  }

  const data = {
    eventId,
    pagerSessionId,
    pagerRevision: job.session?.revision ?? pagerRevision,
  };

  // Use the original rows for this decision, even if a retry shows a newer title.
  const visibleUnits =
    job.rowRegions?.filter((region) => !disabledRegions.includes(region))
      .length ?? pagerRevision;
  if (androidPagerRows && visibleUnits > 1)
    return { ...base, data: { ...data, pagerTitle: title, pagerBody: body } };

  const level = showsContent(body, {
    showTestEvents: false,
    showVajaEvents: false,
  })
    ? iosPagerAlerts
    : null;
  return {
    ...base,
    title,
    body,
    data,
    channelId: "pager-alerts",
    tag: pagerSessionId,
    collapseId: pagerSessionId,
    ...(title.includes("\n") && { categoryId: "pager-units" }),
    // iOS supplies the default critical sound when none is specified.
    ...(level !== "critical" && { sound: "default" }),
    ...(level && { interruptionLevel: level, relevanceScore: 1 }),
  };
}

async function post(endpoint: string, body: object, accessToken?: string) {
  const response = await fetch(`https://exp.host/--/api/v2/push/${endpoint}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Expo HTTP ${response.status}`);
  }

  const payload = await response.json();
  if (!payload.data || payload.errors) throw new Error("Invalid Expo response");
  return payload.data;
}

// Tickets are positional; receipts are keyed by the ticket ID.
export async function expoResults(
  job: ClaimedPush,
  recipients: PushRecipient[],
  state: PushPhase,
  users: FirestoreUsers,
  accessToken?: string,
): Promise<(ExpoResult | undefined)[]> {
  if (state === PushState.PENDING) {
    const messages = recipients.map((recipient) =>
      message(job, recipient, users),
    );
    const tickets = await post("send", messages, accessToken);
    if (!Array.isArray(tickets)) throw new Error("Invalid Expo tickets");
    return tickets;
  }
  const ids = recipients.map((recipient) => recipient.ticketId!);
  const receipts = await post("getReceipts", { ids }, accessToken);
  return ids.map((id) => receipts[id]);
}
