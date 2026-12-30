import type { Device } from "@/types/notifications/device";
import {
  PushKind,
  type PushNotification,
  type PushSession,
} from "@/types/notifications/push-notification";
import { logError, logInfo } from "@/log";

interface ExpoResponse {
  data: { status: "ok" | "error"; id?: string; details?: { error?: string } }[];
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
    return { ...notification, title: alert.title, data: { kind: alert.kind } };

  const { disabledRegions, androidPagerRows } = device;
  const visibleUnits = alert.session.rowRegions.filter(
    (region) => !disabledRegions.includes(region),
  ).length;
  // A newer session supersedes updates, but not this device's first alert.
  let session = alert.session;
  if (latest?.id === session.id) session = latest;
  else if (latest && visibleUnits !== 1) return;

  const title = session.title
    .split("\n")
    .filter((_, i) => !disabledRegions.includes(session.rowRegions[i]!))
    .join("\n");
  const data = {
    eventId: alert.eventId,
    pagerSessionId: session.id,
    pagerRevision: session.revision,
  };
  if (androidPagerRows && visibleUnits > 1)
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
  alert: PushNotification,
  devices: Device[],
  latest?: PushSession,
) {
  const accessToken = process.env.EXPO_ACCESS_TOKEN;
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
  for (const { status, id, details } of data) {
    if (status === "error")
      logError(`Expo rejected push: ${details?.error ?? "unknown error"}`);
    else if (alert.kind === PushKind.DOWNTIME && id)
      logInfo(`Expo accepted ${alert.title}; receipt ID: ${id}`);
  }
}
