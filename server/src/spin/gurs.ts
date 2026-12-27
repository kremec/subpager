import type {
  GursFeature,
  GursHouseNumber,
  GursPlaceLayer,
  GursPoint,
  GursQuery,
} from "@/types/spin/gurs";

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

async function features<T>(query: GursQuery) {
  const { layer, fields, filter, signal } = query;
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
  return data.features as GursFeature<T>[];
}

export async function isRegisteredPlace(
  layer: GursPlaceLayer,
  names: string[],
  signal: AbortSignal,
) {
  const rows = await features<{ NAZIV: string }>({
    layer,
    fields: "NAZIV",
    filter: nameFilter("NAZIV", names),
    signal,
  });
  return rows.some(({ properties }) =>
    names.includes(normalizeAddress(properties.NAZIV)),
  );
}

export async function findHouseNumbers(
  names: string[],
  number: string,
  suffix: string,
  signal: AbortSignal,
): Promise<GursPoint[]> {
  const street = nameFilter("ULICA_NAZIV", names);
  const town = nameFilter("NASELJE_NAZIV", names);
  const rows = await features<GursHouseNumber>({
    layer: "NASLOVI_HS",
    fields:
      "GEOM,ULICA_NAZIV,NASELJE_NAZIV,OBCINA_NAZIV,HS_STEVILKA,HS_DODATEK",
    filter: [
      `HS_STEVILKA=${number}`,
      suffix ? `HS_DODATEK ILIKE '${suffix}'` : "HS_DODATEK IS NULL",
      `(${street} OR (ULICA_NAZIV IS NULL AND (${town})))`,
    ].join(" AND "),
    signal,
  });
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
