import { logError } from "@/log";
import type { pagerNotification } from "@/notifications/pager-notification";
import type { PushSession } from "@/types/notifications/push-session";
import { regions, type Region } from "@shared/event-filters";
import { z } from "zod";

export const deviceSchema = z.object({
  approved: z.literal(true),
  expoPushToken: z.string().min(1),
  disabledRegions: z.array(z.enum(regions)).default([]),
  showTestEvents: z.boolean().optional(),
  showVajaEvents: z.boolean().optional(),
  maintainer: z.boolean().catch(false),
  androidPagerRows: z.boolean().catch(false),
});

export type Device = z.infer<typeof deviceSchema>;
export type PushNotification =
  | NonNullable<ReturnType<typeof pagerNotification>>
  | { kind: "downtime"; title: string; body: string; expiresAt: number };

interface ExpoTicket {
  status: "ok" | "error";
  details?: { error?: string };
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
  if (alert.kind === "downtime")
    return { ...notification, title: alert.title, data: { kind: alert.kind } };

  const { disabledRegions, androidPagerRows } = device;
  const { eventId } = alert;
  const session = latest ?? alert.session;
  const visible = (region: Region) => !disabledRegions.includes(region);
  const title = session.title
    .split("\n")
    .filter((_, i) => visible(session.rowRegions[i]!))
    .join("\n");
  const pagerSessionId = session.id;
  const data = { eventId, pagerSessionId, pagerRevision: session.revision };
  // Use the original revision for sound even if a peer has added rows since.
  if (androidPagerRows && alert.session.rowRegions.filter(visible).length > 1)
    return { ...base, data: { ...data, pagerTitle: title, pagerBody: body } };

  return {
    ...notification,
    title,
    data,
    tag: pagerSessionId,
    collapseId: pagerSessionId,
    categoryId: "pager-units",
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
  for (const ticket of data as ExpoTicket[])
    if (ticket.status !== "ok")
      logError(
        `Expo rejected push: ${ticket.details?.error ?? "unknown error"}`,
      );
}
