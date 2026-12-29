import { z } from "zod";

import { regions } from "@shared/event-filters";

const dateTime = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "short",
  timeStyle: "short",
  hour12: false,
});

export const mapUrl = (query: string) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;

const receptionSchema = z
  .object({
    ric: z.number(),
    time: z.string(),
    unitName: z.string().optional(),
    region: z.enum(regions).default("unknown"),
  })
  .transform((reception) => ({
    ...reception,
    unitName: reception.unitName || String(reception.ric),
    timeLabel: dateTime.format(new Date(reception.time)),
  }));

const spinEventSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    description: z.string(),
    eventAt: z.string(),
    municipality: z.string().optional(),
    category: z.string().optional(),
    latitude: z.number().optional(),
    longitude: z.number().optional(),
  })
  .transform((event) => ({
    ...event,
    label: event.municipality || event.title,
    timeLabel: dateTime.format(new Date(event.eventAt)),
    url: `https://spin3.sos112.si/javno/zemljevid/${event.id}`,
    mapUrl:
      event.latitude != null && event.longitude != null
        ? mapUrl(`${event.latitude},${event.longitude}`)
        : null,
  }));

export const eventSchema = z.object({
  id: z.string(),
  content: z.string(),
  receptions: receptionSchema.array(),
  location: z.string().nullable(),
  spinEvent: spinEventSchema.nullable(),
});

export type StoredEvent = z.input<typeof eventSchema>;
export type Event = z.infer<typeof eventSchema>;
export type SpinEvent = z.infer<typeof spinEventSchema>;

export type EventChanges = {
  events: StoredEvent[];
  removedIds: string[];
  cursor: { seconds: number; nanoseconds: number };
};
