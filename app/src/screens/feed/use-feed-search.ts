import { useMemo } from "react";

import type { Event } from "@/types/events";

const normalize = (text: string) =>
  text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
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
