import { createErrorReporter } from "../log";

interface SpinAddress {
  address: string;
  latitude: number;
  longitude: number;
}

const cache = new Map<string, SpinAddress[]>();
const report = createErrorReporter("GURS address lookup");

function normalized(text: string) {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

// Pagers often omit č/š/ž. Wildcards are only for retrieval, never acceptance.
function matches(field: string, names: string[]) {
  return names
    .map((name) => `${field} ILIKE '${name.replace(/[csz]/g, "_")}'`)
    .join(" OR ");
}

async function features<T>(
  layer: string,
  fields: string,
  filter: string,
  signal: AbortSignal,
) {
  const region = layer === "NASLOVI_HS" ? "KN" : "RPE";
  const url = new URL(
    `https://ipi.eprostor.gov.si/wfs-si-gurs-${region.toLowerCase()}/wfs`,
  );
  url.search = new URLSearchParams({
    service: "WFS",
    version: "2.0.0",
    request: "GetFeature",
    typeNames: `SI.GURS.${region}:${layer}`,
    srsName: "EPSG:4326",
    outputFormat: "application/json",
    propertyName: fields,
    count: "100",
    CQL_FILTER: filter,
  }).toString();
  const response = await fetch(url, { signal });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status}`);
  }
  const data = await response.json();
  if (
    !Array.isArray(data.features) ||
    data.numberMatched !== data.features.length
  )
    throw new Error("Incomplete GURS response");
  return data.features as {
    properties: T;
    geometry: { coordinates: [number, number] };
  }[];
}

async function registered(layer: string, names: string[], signal: AbortSignal) {
  const rows = await features<{ NAZIV: string }>(
    layer,
    "NAZIV",
    matches("NAZIV", names),
    signal,
  );
  return rows.some(({ properties }) =>
    names.includes(normalized(properties.NAZIV)),
  );
}

async function houseNumbers(
  names: string[],
  number: string,
  suffix: string,
  signal: AbortSignal,
) {
  const rows = await features<{
    ULICA_NAZIV: string | null;
    NASELJE_NAZIV: string;
    OBCINA_NAZIV: string;
    HS_STEVILKA: number;
    HS_DODATEK: string | null;
  }>(
    "NASLOVI_HS",
    "GEOM,ULICA_NAZIV,NASELJE_NAZIV,OBCINA_NAZIV,HS_STEVILKA,HS_DODATEK",
    [
      `HS_STEVILKA=${number}`,
      suffix ? `HS_DODATEK ILIKE '${suffix}'` : "HS_DODATEK IS NULL",
      `(${matches("ULICA_NAZIV", names)} OR (ULICA_NAZIV IS NULL AND (${matches("NASELJE_NAZIV", names)})))`,
    ].join(" AND "),
    signal,
  );
  return rows
    .filter(
      ({ properties: p }) =>
        String(p.HS_STEVILKA) === number &&
        normalized(p.HS_DODATEK ?? "") === suffix,
    )
    .map(({ properties: p, geometry }) => ({
      street: p.ULICA_NAZIV ?? p.NASELJE_NAZIV,
      town: p.NASELJE_NAZIV,
      municipality: p.OBCINA_NAZIV,
      longitude: geometry.coordinates[0],
      latitude: geometry.coordinates[1],
    }));
}

function parseAddress(text: string) {
  const match =
    /(?:^|, *)(([a-z0-9. -]+?) \/?(\d{1,4})([a-z]| [a-z](?=,|$))?)(?=,|$| ([a-z. ()-]+)$)/.exec(
      text,
    );
  if (!match) return;
  // Don't mistake a house suffix or distance for a note. "v" means "in".
  const note = match[5];
  if (note && !note.startsWith("v ") && /^(?:[a-z]|km)\b/.test(note)) return;
  const before = match[2]!.trim();
  const number = match[3]!;
  const suffix = match[4]?.trim() ?? "";
  const words = before.split(" ").slice(-5);
  const names = words.map((_, i) => words.slice(i).join(" "));
  return { source: match[1]!, before, names, number, suffix };
}

// A venue can precede an address just like a town. Reject a conflicting
// place or a longer official street, not the name of the building.
async function hasConflictingPlace(
  context: string[],
  before: string,
  prefix: string,
  signal: AbortSignal,
) {
  if (context.some((part) => !/^[a-z0-9. -]+$/.test(part))) return true;
  // A landmark and town often share one clause ("LIDL KRANJ").
  // Keep abbreviated names together ("Vel. Lašče" is not "Lašče").
  const towns = context.flatMap((part) => {
    if (part.includes(".")) return [part];
    const words = part.split(" ");
    const names = [part];
    for (let i = 1; i < words.length && i <= 3; i++)
      names.push(words.slice(-i).join(" "));
    return names;
  });
  const conflict = await Promise.all([
    registered("NASELJA", prefix ? [...towns, before] : towns, signal),
    registered("OBCINE", towns, signal),
    prefix && registered("ULICE", [before], signal),
  ]);
  return conflict.some(Boolean);
}

async function lookup(
  text: string,
  signal: AbortSignal,
): Promise<SpinAddress[]> {
  const address = parseAddress(text);
  if (!address) return [];
  const { source, before, names, number, suffix } = address;
  const points = await houseNumbers(names, number, suffix, signal);
  // Prefer "Nova vas" over "Vas", then use a stated town to disambiguate.
  const name = names.find((name) =>
    points.some((p) => normalized(p.street) === name),
  );
  if (!name) return [];
  const exact = points.filter((p) => normalized(p.street) === name);
  const prefix = before.slice(0, -name.length).trim();
  const context = text
    .replace(source, prefix)
    .split(/[,()]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const places = " " + context.join(" ") + " ";
  const local = exact.filter(({ town, municipality }) =>
    [town, municipality].some((place) =>
      places.includes(" " + normalized(place) + " "),
    ),
  );

  if (
    !local.length &&
    context.length &&
    (await hasConflictingPlace(context, before, prefix, signal))
  )
    return [];
  return (local.length ? local : exact).map(
    ({ street, town, municipality, latitude, longitude }) => {
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude))
        throw new Error("Missing GURS coordinates");
      const places = [...new Set([town, municipality])].filter(
        (place) => place !== street,
      );
      return {
        address: [street + " " + number + suffix, ...places].join(", "),
        latitude,
        longitude,
      };
    },
  );
}

export async function geocodeSpinAddress(
  location: string,
): Promise<SpinAddress[] | null> {
  const text = normalized(location);
  const cached = cache.get(text);
  if (cached) return cached;
  try {
    const result = await lookup(text, AbortSignal.timeout(10_000));
    if (cache.size >= 200) cache.delete(cache.keys().next().value!);
    cache.set(text, result);
    report(null);
    return result;
  } catch (error) {
    report(error instanceof Error ? error.message : String(error));
    return null;
  }
}

export function spinDistanceMetres(
  a: { latitude?: number; longitude?: number },
  b: { latitude: number; longitude: number },
): number {
  if (a.latitude === undefined || a.longitude === undefined) return Infinity;
  const radians = Math.PI / 180;
  const latitude = (b.latitude - a.latitude) * radians;
  const longitude = (b.longitude - a.longitude) * radians;
  const h =
    Math.sin(latitude / 2) ** 2 +
    Math.cos(a.latitude * radians) *
      Math.cos(b.latitude * radians) *
      Math.sin(longitude / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(Math.min(1, h)));
}
