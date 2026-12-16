import { createErrorReporter } from "../log";
import { isObject } from "../radio/decoder";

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

// Ask GURS for all plausible street or settlement names in one request.
// A pager can omit č/š/ž. Wildcards are only for retrieval; verify every result below.
async function lookup(names: string[], number: string, suffix: string) {
  const patterns = names.map((name) => name.replace(/[csz]/g, "_"));
  const matches = (field: string) =>
    patterns.map((name) => `${field} ILIKE '${name}'`).join(" OR ");
  const url = new URL("https://ipi.eprostor.gov.si/wfs-si-gurs-kn/wfs");
  url.search = new URLSearchParams({
    service: "WFS",
    version: "2.0.0",
    request: "GetFeature",
    typeNames: "SI.GURS.KN:NASLOVI_HS",
    srsName: "EPSG:4326",
    outputFormat: "application/json",
    propertyName:
      "GEOM,ULICA_NAZIV,NASELJE_NAZIV,OBCINA_NAZIV,HS_STEVILKA,HS_DODATEK",
    count: "100",
    CQL_FILTER: [
      `HS_STEVILKA=${number}`,
      suffix ? `HS_DODATEK ILIKE '${suffix}'` : "HS_DODATEK IS NULL",
      `(${matches("ULICA_NAZIV")} OR (ULICA_NAZIV IS NULL AND (${matches("NASELJE_NAZIV")})))`,
    ].join(" AND "),
  }).toString();

  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data: unknown = await response.json();
  if (
    !isObject(data) ||
    !Array.isArray(data.features) ||
    data.numberMatched !== data.features.length
  )
    throw new Error("Invalid or incomplete GURS response");
  return data.features.map(({ properties, geometry }) => {
    const {
      ULICA_NAZIV,
      NASELJE_NAZIV,
      OBCINA_NAZIV,
      HS_STEVILKA,
      HS_DODATEK,
    } = properties;
    const [longitude, latitude] = geometry.coordinates;
    const street = ULICA_NAZIV ?? NASELJE_NAZIV;
    if (
      typeof street !== "string" ||
      typeof NASELJE_NAZIV !== "string" ||
      typeof OBCINA_NAZIV !== "string" ||
      !Number.isFinite(longitude) ||
      !Number.isFinite(latitude) ||
      Math.abs(longitude) > 180 ||
      Math.abs(latitude) > 90
    )
      throw new Error("Invalid GURS address");
    return {
      street,
      town: NASELJE_NAZIV,
      municipality: OBCINA_NAZIV,
      number: String(HS_STEVILKA),
      suffix: normalized(HS_DODATEK ?? ""),
      longitude,
      latitude,
    };
  });
}

export async function geocodeSpinAddress(
  location: string,
): Promise<SpinAddress[] | null> {
  const cached = cache.get(location);
  if (cached) return cached;

  const text = normalized(location);
  // Keep the full location for display. Only a complete house number can give
  // a point precise enough for the provisional match distance check.
  const match =
    /(?:^|, *)(([a-z0-9. -]+?) \/?(\d{1,4})([a-z]| [a-z](?=,|$))?)(?=,|$| (?:pri|pred|za|ob|nasproti|na|v) )/.exec(
      text,
    );
  if (!match) return [];
  const before = match[2]!.trim();
  const number = match[3]!;
  const suffix = match[4]?.trim() ?? "";
  const words = before.split(" ").slice(-5);
  const names = words.map((_, i) => words.slice(i).join(" "));
  const features = await lookup(names, number, suffix).catch((error) => {
    report(error.message);
    return null;
  });
  if (!features) return null;
  report(null);

  // Prefer "Nova vas" over "Vas", then use any stated town to disambiguate.
  const exact = features.filter(
    (row) => row.number === number && row.suffix === suffix,
  );
  const name = names.find((name) =>
    exact.some((row) => normalized(row.street) === name),
  );
  if (!name) return [];
  const prefix = before.slice(0, -name.length);
  const context = text.replace(match[1]!, prefix).replace(/[, ]+/g, " ").trim();
  const points = exact.filter((row) => normalized(row.street) === name);
  const local = points.filter(({ town, municipality }) =>
    [town, municipality].some((place) =>
      (" " + context + " ").includes(" " + normalized(place) + " "),
    ),
  );
  // Unknown locality: don't drop it to force a match in another town.
  if (
    !local.length &&
    context &&
    (text.includes(",") || !/^(pri|pred|za|ob|nasproti|na|v)\b/.test(context))
  )
    return [];
  const result = (local.length ? local : points).map(
    ({ street, town, municipality, latitude, longitude }) => {
      const places = [...new Set([town, municipality])].filter(
        (place) => place !== street,
      );
      const address = [street + " " + number + suffix, ...places].join(", ");
      return { address, latitude, longitude };
    },
  );
  if (cache.size >= 200) cache.delete(cache.keys().next().value!);
  cache.set(location, result);
  return result;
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
