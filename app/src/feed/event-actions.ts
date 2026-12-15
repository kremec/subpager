import { Share } from "react-native";

import { openURL } from "expo-linking";

import { showErrorToast } from "@/components/ui/toast";
import { t } from "@/translation/use-translation";
import type { PagerEvent } from "@/types/events";

export function openEventLink(url: string) {
  void openURL(url).catch(() => showErrorToast(t("openLinkFailed")));
}

export function shareEvent(event: PagerEvent) {
  const { content, receptions, location, spinEvent } = event;
  const units = receptions.map(
    ({ unitName, timeLabel }) => `• ${unitName} — ${timeLabel}`,
  );
  const sections = [content, [t("shareReceivedBy"), ...units].join("\n")];
  if (location) sections.push(t("shareMap", { url: location.url }));
  if (spinEvent) {
    const { label, timeLabel, description, url, mapUrl } = spinEvent;
    const report = [
      t("shareSpin", { location: label, time: timeLabel }),
      description,
      url,
      mapUrl && t("shareApproximateLocation", { url: mapUrl }),
    ];
    sections.push(report.filter(Boolean).join("\n"));
  }

  const message = sections.filter(Boolean).join("\n\n");
  void Share.share({ message }).catch(() => showErrorToast(t("shareFailed")));
}
