import type { Device } from "@/types/notifications/device";
import {
  PushKind,
  type PushNotification,
  type PushSession,
} from "@/types/notifications/push-notification";
import { logError } from "@/log";

interface ExpoResponse {
  data: { status: "ok" | "error"; details?: { error?: string } }[];
}

function message(
  alert: PushNotification,
  device: Device,
  latest?: PushSession,
) {
  const { body, expiresAt } = alert;
  const base = {
    to: device.expoPushToken,
    priority: "high",
    ttl: Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000)),
  };
  const notification = {
    ...base,
    body,
    sound: "default",
    channelId: "pager-alerts",
    interruptionLevel: "time-sensitive",
    relevanceScore: 1,
  };
  if (alert.kind === PushKind.DOWNTIME)
    return { ...notification, title: alert.title };

  const { disabledRegions, androidPagerRows } = device;
  const visible = (session: PushSession) =>
    session.rows.filter(({ region }) => !disabledRegions.includes(region));
  const original = visible(alert.session);
  if (!original.length) return;
  // A newer session supersedes updates, but not this device's first alert.
  let session = alert.session;
  let rows = original;
  if (latest?.id === session.id) {
    // Keep the original alert if a later revision hides every unit for this device.
    const updated = visible(latest);
    if (latest.rows.length > session.rows.length && updated.length) {
      session = latest;
      rows = updated;
    }
  } else if (latest && original.length !== 1) return;

  const title = rows.map((row) => row.title).join("\n");
  const data = {
    pagerSessionId: session.id,
    pagerRevision: session.rows.length,
  };
  if (androidPagerRows && original.length > 1)
    return { ...base, data: { ...data, pagerTitle: title, pagerBody: body } };

  return {
    ...notification,
    title,
    data,
    tag: session.id,
    collapseId: session.id,
    categoryId: "pager-units",
  };
}

export async function sendPush(
  accessToken: string,
  alert: PushNotification,
  devices: Device[],
  latest?: PushSession,
) {
  const messages = devices
    .map((device) => message(alert, device, latest))
    .filter((item) => item !== undefined);
  if (!messages.length) return;
  const response = await fetch("https://exp.host/--/api/v2/push/send", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-encoding": "gzip",
      ...(accessToken && { authorization: `Bearer ${accessToken}` }),
    },
    body: Bun.gzipSync(JSON.stringify(messages)),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Expo HTTP ${response.status}`);
  const { data }: ExpoResponse = await response.json();
  for (const { status, details } of data)
    if (status === "error")
      logError(`Expo rejected push: ${details?.error ?? "unknown error"}`);
}
