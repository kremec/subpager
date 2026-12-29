import { useMemo } from "react";

import type { Event } from "@/types/events";

// Hermes can skip the Unicode lookup for word characters, which never include marks.
const combiningMarks = /(?!\w)\p{Mark}/gu;
const normalize = (text: string) =>
  text.toLowerCase().normalize("NFD").replace(combiningMarks, "");
const searchText = (event: Event) => {
  const { receptions, content, spinEvent } = event;
  return [
    ...receptions.flatMap(({ ric, unitName }) => [ric, unitName]),
    content,
    spinEvent?.title,
    spinEvent?.description,
    spinEvent?.municipality,
    spinEvent?.category,
  ].join(" ");
};

export function useFeedSearch(items: Event[], query = "") {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  const source = terms.length ? items : undefined;
  const index = useMemo(
    () => source?.map((item) => ({ item, text: normalize(searchText(item)) })),
    [source],
  );
  if (!index) return items;

  return index
    .filter(({ text }) => terms.every((term) => text.includes(term)))
    .map(({ item }) => item);
}
