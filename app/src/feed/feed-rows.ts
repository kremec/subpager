import { db } from "@/db/client";
import { syncCursor } from "@/db/repositories/pager-repository";
import { eventsTable } from "@/db/schema";
import type { PagerMessage } from "@/pager/types";
import { useConnectionStore } from "@/stores/connection-store";
import { t } from "@/translation/use-translation";
import type { Preferences } from "@/types/settings";
import { regionOf, showsContent } from "@shared/message-filters";

export function readFeed() {
  const { uid, hasAccess } = useConnectionStore.getState();
  if (!uid || !hasAccess(uid)) return;
  try {
    return {
      uid,
      messages: db.select().from(eventsTable).all(),
      loading: !syncCursor(),
    };
  } catch {
    return { uid, messages: [], loading: false, error: t("historyReadFailed") };
  }
}

export function visibleFeedItems(
  messages: PagerMessage[],
  preferences: Preferences,
) {
  const { disabledRegions } = preferences;
  const filtered: PagerMessage[] = [];
  for (const message of messages) {
    if (!showsContent(message.content, preferences)) continue;
    const receptions = disabledRegions.length
      ? message.receptions.filter(
          (row) => !disabledRegions.includes(regionOf(row)),
        )
      : message.receptions;
    if (!receptions.length) continue;
    filtered.push(
      receptions.length === message.receptions.length
        ? message
        : { ...message, receptions },
    );
  }
  return filtered.sort(
    (a, b) =>
      b.receptions.at(-1)!.time.localeCompare(a.receptions.at(-1)!.time) ||
      b.id.localeCompare(a.id),
  );
}
