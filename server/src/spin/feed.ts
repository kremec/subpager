import { createHash } from "node:crypto";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import type { SpinEvent } from "@shared/events";
import { z } from "zod";

export function spinRevision(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

// Firestore rejects undefined fields.
function defined<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== undefined),
  ) as T;
}

// Field order is part of the revision hash.
export function publicSpinEvent(event: SpinEvent): SpinEvent {
  return defined({
    id: event.id,
    title: event.title,
    description: hasSpinReport(event) ? event.description : "",
    eventAt: event.eventAt,
    category: event.category,
    municipality: event.municipality,
    reportedAtLocal: event.reportedAtLocal,
    latitude: event.latitude,
    longitude: event.longitude,
  });
}

const text = z.string().trim();
const optionalText = text.nullish().transform((value) => value || undefined);

const feedChannel = z.object({
  item: z
    .array(
      z.object({
        guid: text.optional(),
        link: text.optional(),
        title: text.min(1),
        description: text,
        pubDate: text,
      }),
    )
    .default([]),
});

const spinDetail = z.object({
  statusCode: z.literal(200).optional(),
  value: z
    .object({
      besedilo: optionalText,
      obcinaNaziv: optionalText,
      dogodekNaziv: optionalText,
      intervencijaVrstaNaziv: z.unknown().optional(),
      prijavaCas: text
        .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:[0-5]\d(?:\.\d{1,7})?$/)
        .nullish(),
      wgsLatApprox: z.number().min(-90).max(90).nullish(),
      wgsLonApprox: z.number().min(-180).max(180).nullish(),
    })
    .optional(),
});

function incidentId(value = ""): string {
  const url = new URL(value);
  const id = /^\/javno\/zemljevid\/([1-9]\d*)\/?$/.exec(url.pathname)?.[1];
  if (
    url.origin !== "https://spin3.sos112.si" ||
    !id ||
    url.search ||
    url.hash ||
    !Number.isSafeInteger(Number(id))
  ) {
    throw new Error("Invalid SPIN incident ID");
  }
  return id;
}

export function parseSpinFeed(xml: string): SpinEvent[] {
  if (XMLValidator.validate(xml) !== true)
    throw new Error("Invalid SPIN RSS XML");
  const channel = new XMLParser({
    parseTagValue: false,
    trimValues: false,
    htmlEntities: true,
    isArray: (name) => name === "item",
  }).parse(xml).rss?.channel;
  // An empty channel is parsed as text.
  if (typeof channel === "string" && !channel.trim()) return [];
  const items = feedChannel.parse(channel).item.map((item) => {
    const id = incidentId(item.guid ?? item.link);
    if (item.link !== undefined && incidentId(item.link) !== id)
      throw new Error("Conflicting SPIN incident IDs");
    return {
      id,
      title: item.title,
      description: item.description,
      eventAt: new Date(item.pubDate).toISOString(),
    };
  });
  if (new Set(items.map((item) => item.id)).size !== items.length)
    throw new Error("Duplicate SPIN incident ID");
  return items;
}

export function parseSpinDetail(payload: unknown): Partial<SpinEvent> {
  const { value } = spinDetail.parse(payload);
  if (!value) return {};
  // Throws if the date does not exist.
  if (value.prijavaCas) Temporal.PlainDateTime.from(value.prijavaCas);
  return defined({
    description:
      value.besedilo === value.obcinaNaziv ? undefined : value.besedilo,
    municipality: value.obcinaNaziv,
    category:
      value.dogodekNaziv ?? optionalText.parse(value.intervencijaVrstaNaziv),
    reportedAtLocal: value.prijavaCas ?? undefined,
    latitude: value.wgsLatApprox ?? undefined,
    longitude: value.wgsLonApprox ?? undefined,
  });
}

export function hasSpinReport(
  event: SpinEvent,
  municipalities?: ReadonlySet<string>,
): boolean {
  const description = event.description.trim();
  return (
    description !== "" &&
    description.toLowerCase() !== event.municipality?.trim().toLowerCase() &&
    !municipalities?.has(description)
  );
}

// SPIN's local times use the later occurrence when the autumn hour repeats.
export function spinReportedAtUtc(local: string): string {
  const time = Temporal.PlainDateTime.from(local);
  const zoned = time.toZonedDateTime("Europe/Ljubljana", {
    disambiguation: "later",
  });
  // Reject nonexistent local times during the spring transition.
  if (!zoned.toPlainDateTime().equals(time))
    throw new Error("Invalid SPIN local report time");
  return zoned.toInstant().toString({ fractionalSecondDigits: 3 });
}
