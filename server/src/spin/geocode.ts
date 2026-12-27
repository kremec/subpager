import { errorMessage } from "@/log";
import {
  findHouseNumbers,
  isRegisteredPlace,
  normalizeAddress,
  type GursPoint,
} from "@/spin/gurs";
import type { SpinReport } from "@/types/spin/catalog";

export type SpinAddress = ReturnType<typeof formatAddress>;

const cache = new Map<string, SpinAddress[]>();
const addressPattern =
  /(?:^|, *)(?<source>(?<name>[a-z0-9. -]+?) \/?(?<number>\d{1,4})(?<suffix>[a-z]| [a-z](?=,|$))?)(?=,|$| (?<note>[a-z. ()-]+)$)/;

// A landmark and town often share one clause ("LIDL KRANJ").
// Keep abbreviated names together ("Vel. Lašče" is not "Lašče").
function possibleTowns(part: string) {
  if (part.includes(".")) return [part];
  const words = part.split(" ");
  const names = [part];
  for (let i = 1; i < words.length && i <= 3; i++)
    names.push(words.slice(-i).join(" "));
  return names;
}

// A venue can precede an address just like a town. Reject a conflicting
// place or a longer official street, not the name of the building.
async function hasConflictingPlace(
  context: string[],
  longerName: string | undefined,
  signal: AbortSignal,
) {
  if (context.some((part) => !/^[a-z0-9. -]+$/.test(part))) return true;
  const towns = context.flatMap(possibleTowns);
  const settlements = longerName ? [...towns, longerName] : towns;
  const conflicts = await Promise.all([
    isRegisteredPlace("NASELJA", settlements, signal),
    isRegisteredPlace("OBCINE", towns, signal),
    longerName && isRegisteredPlace("ULICE", [longerName], signal),
  ]);
  return conflicts.some(Boolean);
}

function formatAddress(point: GursPoint, houseNumber: string) {
  const { street, town, municipality, latitude, longitude } = point;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude))
    throw new Error("Missing GURS coordinates");
  const places = new Set([town, municipality]);
  places.delete(street);
  return {
    address: [street + " " + houseNumber, ...places].join(", "),
    latitude,
    longitude,
  };
}

async function lookup(text: string, signal: AbortSignal) {
  const { source, name, number, suffix, note } =
    addressPattern.exec(text)?.groups ?? {};
  if (!source || !name || !number) return [];
  // Don't mistake a house suffix or distance for a note. "v" means "in".
  if (note && !note.startsWith("v ") && /^(?:[a-z]|km)\b/.test(note)) return [];

  // Try "Lidl Nova vas", "Nova vas", then "vas". Keep "Lidl" as a town
  // clue if "Nova vas" is the longest official match.
  const fullName = name.trim();
  const words = fullName.split(" ").slice(-5);
  const names = words.map((_, i) => words.slice(i).join(" "));
  const letter = suffix?.trim() ?? "";
  const points = await findHouseNumbers(names, number, letter, signal);
  const byStreet = Map.groupBy(points, (point) =>
    normalizeAddress(point.street),
  );
  const street = names.find((candidate) => byStreet.has(candidate));
  if (!street) return [];

  const matches = byStreet.get(street)!;
  const prefix = fullName.slice(0, -street.length).trim();
  const context = text
    .replace(source, prefix)
    .split(/[,()]/)
    .map((part) => part.trim())
    .filter(Boolean);
  const surroundingText = " " + context.join(" ") + " ";
  const local = matches.filter(({ town, municipality }) =>
    [town, municipality].some((place) =>
      surroundingText.includes(" " + normalizeAddress(place) + " "),
    ),
  );

  if (!local.length && context.length) {
    const longerName = prefix ? fullName : undefined;
    if (await hasConflictingPlace(context, longerName, signal)) return [];
  }
  const candidates = local.length ? local : matches;
  return candidates.map((point) => formatAddress(point, number + letter));
}

export class GeocodeError extends Error {}

export async function geocodeSpinAddress(location: string) {
  const text = normalizeAddress(location);
  const cached = cache.get(text);
  if (cached) return cached;
  try {
    const result = await lookup(text, AbortSignal.timeout(10_000));
    if (cache.size >= 200) cache.delete(cache.keys().next().value!);
    cache.set(text, result);
    return result;
  } catch (error) {
    throw new GeocodeError(`GURS address lookup: ${errorMessage(error)}`);
  }
}

export function spinDistanceMetres(a: SpinReport, b: SpinAddress): number {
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
