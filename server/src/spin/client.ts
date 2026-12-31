import { z } from "zod";

import type { SpinReport } from "@/types/spin/catalog";

const text = z.string().trim();

const detailSchema = z.object({
  statusCode: z.literal(200).optional(),
  // Incidents that aren't public have no value.
  value: z
    .object({
      intervencijaVrstaNaziv: text,
      dogodekNaziv: text.nullish(),
      obcinaNaziv: text,
      // The narrative usually follows hours after the incident.
      besedilo: text.nullish(),
      nastanekCas: text,
      prijavaCas: text,
      wgsLatApprox: z.number(),
      wgsLonApprox: z.number(),
    })
    .nullish(),
});

async function get(url: string, signal: AbortSignal) {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  if (!response.ok) throw new Error(`SPIN HTTP ${response.status}`);
  return response;
}

// Compare the raw items for changes. Only the detail API supplies coordinates.
export async function fetchFeed(signal: AbortSignal) {
  const url = "https://spin3.sos112.si/javno/ODApi/true";
  const xml = await (await get(url, signal)).text();
  if (!xml.includes("<rss")) throw new Error("Invalid SPIN RSS");
  const items = new Map<string, string>();
  for (const [item] of xml.matchAll(/<item\b[^>]*>.*?<\/item>/gs)) {
    const id = /zemljevid\/(\d+)/.exec(item)?.[1];
    if (id) items.set(id, item);
  }
  return items;
}

// SPIN's local times use the later occurrence when the autumn hour repeats.
function localToUtc(local: string) {
  return Temporal.PlainDateTime.from(local)
    .toZonedDateTime("Europe/Ljubljana", { disambiguation: "later" })
    .toInstant()
    .toString({ fractionalSecondDigits: 3 });
}

export async function fetchReport(
  id: string,
  signal: AbortSignal,
): Promise<SpinReport | undefined> {
  const url = `https://spin3.sos112.si/api/javno/lokacija/${id}`;
  const { value } = detailSchema.parse(await (await get(url, signal)).json());
  if (!value) return;
  const { obcinaNaziv: municipality, besedilo } = value;
  // SPIN sometimes gives only the town's name instead of a narrative.
  const placeholder = besedilo?.toLowerCase() === municipality.toLowerCase();
  return {
    id,
    title: value.intervencijaVrstaNaziv,
    description: (!placeholder && besedilo) || "",
    eventAt: localToUtc(value.nastanekCas),
    category: value.dogodekNaziv || value.intervencijaVrstaNaziv,
    municipality,
    reportedAtLocal: value.prijavaCas,
    latitude: value.wgsLatApprox,
    longitude: value.wgsLonApprox,
  };
}
