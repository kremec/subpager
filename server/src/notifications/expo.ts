import { showsContent } from "../../../shared/event-filters";
import type { FirestoreUsers } from "../users";
import type { ClaimedPush, PushRecipient } from "./delivery";

export interface ExpoResult {
  status: "ok" | "error";
  id?: string;
  details?: { error?: string };
}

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
  const revision = job.pagerRevision ?? 0;
  const pager =
    job.pagerSessionId && revision
      ? {
          eventId: job.eventId,
          pagerSessionId: job.pagerSessionId,
          pagerRevision: job.session?.revision ?? revision,
        }
      : undefined;
  const {
    disabledRegions: disabled,
    androidPagerRows,
    iosPagerAlerts,
  } = users.pagerSettings(recipient);
  const rows = job.session ?? job;
  const title = rows.title
    .split("\n")
    .filter(
      (_, i) => !rows.rowRegions || !disabled.includes(rows.rowRegions[i]!),
    )
    .join("\n");
  // A later region may be this device's first alert. Only subsequent
  // visible units can update an existing Android notification.
  const visibleRevision =
    job.rowRegions?.filter((region) => !disabled.includes(region)).length ??
    revision;
  if (pager && visibleRevision > 1 && androidPagerRows)
    return {
      ...base,
      data: { ...pager, pagerTitle: title, pagerBody: job.body },
    };

  const interruptionLevel =
    pager &&
    iosPagerAlerts &&
    showsContent(job.body, {
      showTestEvents: false,
      showVajaEvents: false,
    })
      ? iosPagerAlerts
      : null;
  return {
    ...base,
    title,
    body: job.body,
    data:
      pager ??
      (job.kind === "downtime"
        ? { kind: "downtime" }
        : { eventId: job.eventId }),
    // iOS supplies the default critical sound when none is specified.
    ...(interruptionLevel !== "critical" && { sound: "default" }),
    ...(interruptionLevel && { interruptionLevel, relevanceScore: 1 }),
    channelId: "pager-alerts",
    ...(pager && {
      tag: pager.pagerSessionId,
      collapseId: pager.pagerSessionId,
      ...(title.includes("\n") && { categoryId: "pager-units" }),
    }),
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
  state: "pending" | "receipt",
  users: FirestoreUsers,
  accessToken?: string,
): Promise<(ExpoResult | undefined)[]> {
  if (state === "pending") {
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
