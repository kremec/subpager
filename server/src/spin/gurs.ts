type PlaceLayer = "NASELJA" | "OBCINE" | "ULICE";

interface GursFeature<T> {
  properties: T;
  geometry: { coordinates: [number, number] };
}

interface HouseNumber {
  ULICA_NAZIV: string | null;
  NASELJE_NAZIV: string;
  OBCINA_NAZIV: string;
  HS_STEVILKA: number;
  HS_DODATEK: string | null;
}

export type GursPoint = Awaited<ReturnType<typeof findHouseNumbers>>[number];

export function normalizeAddress(text: string) {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

// Pagers often omit č/š/ž. Wildcards are only for retrieval, never acceptance.
function nameFilter(field: string, names: string[]) {
  return names
    .map((name) => `${field} ILIKE '${name.replace(/[csz]/g, "_")}'`)
    .join(" OR ");
}

async function features<T>(
  layer: PlaceLayer | "NASLOVI_HS",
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
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  if (
    !Array.isArray(data.features) ||
    data.numberMatched !== data.features.length
  )
    throw new Error("Incomplete GURS response");
  return data.features as GursFeature<T>[];
}

export async function isRegisteredPlace(
  layer: PlaceLayer,
  names: string[],
  signal: AbortSignal,
) {
  const filter = nameFilter("NAZIV", names);
  const rows = await features<{ NAZIV: string }>(
    layer,
    "NAZIV",
    filter,
    signal,
  );
  return rows.some(({ properties }) =>
    names.includes(normalizeAddress(properties.NAZIV)),
  );
}

export async function findHouseNumbers(
  names: string[],
  number: string,
  suffix: string,
  signal: AbortSignal,
) {
  const street = nameFilter("ULICA_NAZIV", names);
  const town = nameFilter("NASELJE_NAZIV", names);
  const filter = [
    `HS_STEVILKA=${number}`,
    suffix ? `HS_DODATEK ILIKE '${suffix}'` : "HS_DODATEK IS NULL",
    `(${street} OR (ULICA_NAZIV IS NULL AND (${town})))`,
  ].join(" AND ");
  const fields =
    "GEOM,ULICA_NAZIV,NASELJE_NAZIV,OBCINA_NAZIV,HS_STEVILKA,HS_DODATEK";
  const rows = await features<HouseNumber>(
    "NASLOVI_HS",
    fields,
    filter,
    signal,
  );
  return rows
    .filter(
      ({ properties }) =>
        String(properties.HS_STEVILKA) === number &&
        normalizeAddress(properties.HS_DODATEK ?? "") === suffix,
    )
    .map(({ properties, geometry }) => ({
      street: properties.ULICA_NAZIV ?? properties.NASELJE_NAZIV,
      town: properties.NASELJE_NAZIV,
      municipality: properties.OBCINA_NAZIV,
      longitude: geometry.coordinates[0],
      latitude: geometry.coordinates[1],
    }));
}
