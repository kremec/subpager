import type { PushSession } from "@/types/notifications/push-session";
import { showsContent } from "@shared/event-filters";
import { IosPagerAlerts, type Device } from "@/types/notifications/device";
import {
  PushKind,
  type PushNotification,
} from "@/types/notifications/push-notification";
import { ExpoStatus, type ExpoResult } from "@/types/notifications/expo-result";
import { logError } from "@/log";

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
  if (alert.kind === PushKind.DOWNTIME)
    return {
      ...base,
      title: alert.title,
      body,
      sound: "default",
      channelId: "pager-alerts",
      data: { kind: alert.kind },
    };

  const { disabledRegions, androidPagerRows, iosPagerAlerts } = device;
  const { eventId } = alert;
  const session = latest ?? alert.session;
  const rows = session.title
    .split("\n")
    .filter((_, i) => !disabledRegions.includes(session.rowRegions[i]!));
  const title = rows.join("\n");
  const pagerSessionId = session.id;
  const data = { eventId, pagerSessionId, pagerRevision: session.revision };
  // The first unit visible to this device must still make an audible alert.
  const visibleUnits = alert.session.rowRegions.filter(
    (region) => !disabledRegions.includes(region),
  ).length;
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
    // Android can truncate the first alert to a single line, even when expanded.
    title: androidPagerRows
      ? title.replace(/^(.+) · (.+)$/gm, "$2 · $1")
      : title,
    body,
    data,
    channelId: "pager-alerts",
    tag: pagerSessionId,
    collapseId: pagerSessionId,
    ...(title.includes("\n") && { categoryId: "pager-units" }),
    // iOS supplies the default critical sound when none is specified.
    ...(level !== IosPagerAlerts.CRITICAL && { sound: "default" }),
    ...(level && { interruptionLevel: level, relevanceScore: 1 }),
  };
}

export async function sendPush(
  alert: PushNotification,
  devices: Device[],
  latest?: PushSession,
) {
  if (!devices.length || Date.now() >= alert.expiresAt) return;
  const accessToken = process.env.EXPO_ACCESS_TOKEN;
  const response = await fetch("https://exp.host/--/api/v2/push/send", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(accessToken && { authorization: `Bearer ${accessToken}` }),
    },
    body: JSON.stringify(
      devices.map((device) => message(alert, device, latest)),
    ),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Expo HTTP ${response.status}`);
  }
  const { data, errors } = await response.json();
  if (errors || !Array.isArray(data) || data.length !== devices.length)
    throw new Error("Invalid Expo response");
  for (const ticket of data as ExpoResult[])
    if (ticket.status !== ExpoStatus.OK)
      logError(
        `Expo rejected push: ${ticket.details?.error ?? "unknown error"}`,
      );
}
