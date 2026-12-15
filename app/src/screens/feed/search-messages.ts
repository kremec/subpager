import { formatPagerText } from "@/pager/format-message";
import type { PagerMessage } from "@/pager/types";

const normalize = (text: string) =>
  text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

export function indexMessages(
  messages: PagerMessage[],
): Map<PagerMessage, string> {
  return new Map(
    messages.map((message) => {
      const event = message.spinEvent;
      return [
        message,
        normalize(
          [
            ...message.receptions.flatMap(({ ric, unitName }) => [
              ric,
              unitName,
            ]),
            formatPagerText(message.content),
            event?.title,
            event?.description,
            event?.municipality,
            event?.category,
          ].join(" "),
        ),
      ];
    }),
  );
}

export function searchMessages(
  index: ReadonlyMap<PagerMessage, string>,
  query: string,
): PagerMessage[] {
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  const matches: PagerMessage[] = [];
  for (const [message, text] of index)
    if (terms.every((term) => text.includes(term))) matches.push(message);
  return matches;
}
