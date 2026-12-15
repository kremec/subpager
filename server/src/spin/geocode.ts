import { isObject } from "../radio/decoder";

interface SpinAddress {
  address: string;
  latitude: number;
  longitude: number;
}

const locator =
  "https://geohub.gov.si/ags/rest/services/GeoLokatorji/GH_ISKALNIK_NASLOVI_JEP/GeocodeServer";

function normalized(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

// The locator calls the street Nbrhd and the house number City.
function verifiedAddress(
  candidate: Record<string, unknown>,
  street: string,
  number: string,
  town?: string,
): SpinAddress | undefined {
  const { attributes, location, address, score } = candidate;
  if (
    !isObject(attributes) ||
    !isObject(location) ||
    typeof address !== "string" ||
    score !== 100 ||
    attributes.Status !== "M" ||
    typeof attributes.Nbrhd !== "string" ||
    normalized(attributes.Nbrhd) !== street ||
    typeof attributes.City !== "string" ||
    normalized(attributes.City).replace(/\s/g, "") !== number ||
    (town !== undefined &&
      (typeof attributes.Subregion !== "string" ||
        normalized(attributes.Subregion) !== town))
  )
    return;
  const { x, y } = location;
  if (
    typeof x === "number" &&
    typeof y === "number" &&
    Math.abs(x) <= 180 &&
    Math.abs(y) <= 90
  )
    return { address, latitude: y, longitude: x };
}

const cache = new Map<string, SpinAddress[]>();

export async function geocodeSpinAddress(
  location: string,
): Promise<SpinAddress[]> {
  const cached = cache.get(location);
  if (cached) return cached;

  // Share the deadline and repeated lookups across all parts of one address.
  const signal = AbortSignal.timeout(12_000);
  const responses = new Map<string, Record<string, unknown>[]>();
  async function read(
    path: "suggest" | "findAddressCandidates",
    params: Record<string, string>,
  ) {
    const key = path + ":" + (params.magicKey ?? params.text);
    const previous = responses.get(key);
    if (previous) return previous;
    const url = new URL(`${locator}/${path}`);
    url.search = new URLSearchParams({ f: "json", ...params }).toString();
    const response = await fetch(url, { signal });
    if (!response.ok)
      throw new Error(`SPIN address geocoder HTTP ${response.status}`);
    const payload: unknown = await response.json();
    const rows =
      isObject(payload) &&
      !payload.error &&
      (path === "suggest" ? payload.suggestions : payload.candidates);
    if (!Array.isArray(rows))
      throw new Error("Invalid SPIN address geocoder response");
    const result = rows.filter(isObject);
    responses.set(key, result);
    return result;
  }

  const addresses = new Map<string, SpinAddress>();
  for (const part of location.split(",")) {
    const match = /^(.+?)\s+(\d+\s*[a-z]?)$/i.exec(part.trim());
    if (!match) continue;
    const name = normalized(match[1]!);
    const number = normalized(match[2]!).replace(/\s/g, "");
    for (const text of new Set([location.trim(), part.trim()])) {
      const suggestions = await read("suggest", { text, maxSuggestions: "20" });
      for (const { text: SingleLine, magicKey } of suggestions) {
        if (typeof SingleLine !== "string" || typeof magicKey !== "string")
          continue;
        const [street, house, town] = SingleLine.split(",").map(normalized);
        if (!street || !house || house.replace(/\s/g, "") !== number) continue;
        const prefixed = town && name === `${town} ${street}`;
        if (name !== street && !prefixed) continue;
        const candidates = await read("findAddressCandidates", {
          SingleLine,
          magicKey,
          outSR: "4326",
          outFields: "*",
          maxLocations: "10",
        });
        for (const candidate of candidates) {
          const address = verifiedAddress(
            candidate,
            street,
            number,
            prefixed ? town : undefined,
          );
          if (address) addresses.set(address.address, address);
        }
      }
    }
  }
  const result = [...addresses.values()];
  if (result.length) {
    if (cache.size >= 200) cache.delete(cache.keys().next().value!);
    cache.set(location, result);
  }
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
