import { XMLParser, XMLValidator } from "fast-xml-parser";

import { isObject } from "@/validation";
import type { SpinEvent } from "@shared/events";

const parser = new XMLParser({
  parseTagValue: false,
  trimValues: false,
  htmlEntities: true,
  isArray: (_, path) => path === "rss.channel.item",
});

function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid SPIN text");
  return value.trim();
}

function incidentId(value: unknown): string {
  const url = new URL(text(value));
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
  const channel: unknown = parser.parse(xml).rss?.channel;
  if (typeof channel === "string" && !channel.trim()) return [];
  if (!isObject(channel)) throw new Error("Invalid SPIN RSS channel");
  const items = channel.item ?? [];
  if (!Array.isArray(items)) throw new Error("Invalid SPIN RSS items");
  const ids = new Set<string>();
  return items.map((item): SpinEvent => {
    const id = incidentId(item.guid ?? item.link);
    if (item.link !== undefined && incidentId(item.link) !== id) {
      throw new Error("Conflicting SPIN incident IDs");
    }
    if (ids.has(id)) throw new Error("Duplicate SPIN incident ID");
    ids.add(id);
    const title = text(item.title);
    if (!title) throw new Error("Missing SPIN RSS title");
    return {
      id,
      title,
      description: text(item.description),
      eventAt: new Date(text(item.pubDate)).toISOString(),
    };
  });
}

function optionalText(value: unknown) {
  return value == null ? "" : text(value);
}

function coordinate(value: unknown, limit: number) {
  if (typeof value === "number" && Math.abs(value) <= limit) return value;
  throw new Error("Invalid SPIN approximate coordinate");
}

export function parseSpinDetail(payload: unknown): Partial<SpinEvent> {
  if (
    !isObject(payload) ||
    (payload.statusCode !== undefined && payload.statusCode !== 200)
  )
    throw new Error("SPIN detail request failed");
  const { value = {} } = payload;
  if (!isObject(value)) throw new Error("Invalid SPIN data");
  const description = optionalText(value.besedilo);
  const municipality = optionalText(value.obcinaNaziv);
  const category =
    optionalText(value.dogodekNaziv) ||
    optionalText(value.intervencijaVrstaNaziv);

  // Omit empty fields so a sparse detail cannot erase a previous value.
  const event: Partial<SpinEvent> = {};
  if (description && description !== municipality)
    event.description = description;
  if (municipality) event.municipality = municipality;
  if (category) event.category = category;
  if (value.prijavaCas != null) {
    const local = text(value.prijavaCas);
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?$/.test(local) ||
      new Date(`${local}Z`).toISOString().slice(0, 19) !== local.slice(0, 19)
    )
      throw new Error("Invalid SPIN local report time");
    event.reportedAtLocal = local;
  }
  if (value.wgsLatApprox != null)
    event.latitude = coordinate(value.wgsLatApprox, 90);
  if (value.wgsLonApprox != null)
    event.longitude = coordinate(value.wgsLonApprox, 180);
  return event;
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
