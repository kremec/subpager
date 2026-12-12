import type { SpinEvent } from "@/pager/types";
import { t } from "@/translation/use-translation";

const receivedAtFormatter = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "short",
  timeStyle: "short",
  hour12: false,
});

export function formatReceivedAt(receivedAt: string) {
  return receivedAtFormatter.format(new Date(receivedAt));
}

export function formatRic(ric: number) {
  return String(ric);
}

export function formatRicUnit(ric: number, unitName?: string) {
  return unitName || formatRic(ric);
}

export function formatMessageContent(content: string) {
  return content.replace(/<CR><LF>|<(?:CR|LF)>|\r\n?/g, " ");
}

export function formatPagerText(content: string) {
  return formatMessageContent(content).trim() || t("toneOnlyCall");
}

export function formatSpinReport(event: SpinEvent) {
  const location = event.municipality || event.category || event.title;
  const description = event.description.trim();
  return {
    location,
    description:
      description.toLocaleLowerCase() ===
      event.municipality?.trim().toLocaleLowerCase()
        ? ""
        : description,
  };
}

export function spinEventUrl(id: string) {
  return `https://spin3.sos112.si/javno/zemljevid/${id}`;
}

export function spinMapUrl(event: SpinEvent) {
  if (event.latitude == null || event.longitude == null) return null;
  return `https://www.google.com/maps/search/?api=1&query=${event.latitude},${event.longitude}`;
}
