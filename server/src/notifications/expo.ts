import type { PushSession } from "@/types/notifications/push-session";
import type { Device } from "@/types/notifications/device";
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
  // Older Android renderers can only replace a card already posted by FCM.
  if (androidPagerRows === "all" || (androidPagerRows && visibleUnits > 1))
    return {
      ...base,
      data: {
        ...data,
        pagerTitle: title,
        pagerBody: body,
        pagerAlert: visibleUnits === 1,
      },
    };

  return {
    ...notification,
    title,
    data,
    tag: pagerSessionId,
    collapseId: pagerSessionId,
    ...(title.includes("\n") && { categoryId: "pager-units" }),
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
