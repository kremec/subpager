import type { PagerMessage } from "@/pager/types";

export function messageLocation(message: PagerMessage) {
  const { content, location } = message;
  if (!location?.trim()) return null;
  const start = content.indexOf(location);
  if (start < 0) return null;
  return {
    before: content.slice(0, start),
    location,
    after: content.slice(start + location.length),
    url: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${location}, Slovenija`)}`,
  };
}
