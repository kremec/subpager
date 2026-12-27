import { createErrorReporter, errorMessage } from "@/log";
import {
  findHouseNumbers,
  isRegisteredPlace,
  normalizeAddress,
} from "@/spin/gurs";
import type { SpinAddress } from "@/types/spin/address";
import type { GursPoint } from "@/types/spin/gurs";
import type { SpinEvent } from "@shared/events";

const cache = new Map<string, SpinAddress[]>();
const reportError = createErrorReporter("GURS address lookup");
const addressPattern =
  /(?:^|, *)(?<source>(?<name>[a-z0-9. -]+?) \/?(?<number>\d{1,4})(?<suffix>[a-z]| [a-z](?=,|$))?)(?=,|$| (?<note>[a-z. ()-]+)$)/;

interface ParsedAddress {
  text: string;
  source: string;
  fullName: string;
  names: string[];
  number: string;
  suffix: string;
}

function parseAddress(text: string): ParsedAddress | undefined {
  const { source, name, number, suffix, note } =
    addressPattern.exec(text)?.groups ?? {};
  if (!source || !name || !number) return;
  // Don't mistake a house suffix or distance for a note. "v" means "in".
  if (note && !note.startsWith("v ") && /^(?:[a-z]|km)\b/.test(note)) return;

  const fullName = name.trim();
  const words = fullName.split(" ").slice(-5);
  const names = words.map((_, i) => words.slice(i).join(" "));
  return {
    text,
    source,
    fullName,
    names,
    number,
    suffix: suffix?.trim() ?? "",
  };
}

// For "Lidl Nova vas 12, Krško", try "Lidl Nova vas", "Nova vas", then
// "vas". If "Nova vas" matches, keep "Lidl" and "Krško" as town clues.
function chooseStreet(names: string[], points: GursPoint[]) {
  for (const name of names) {
    const matches = points.filter(
      ({ street }) => normalizeAddress(street) === name,
    );
    if (name && matches.length) return { name, points: matches };
  }
}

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

async function resolveTown(
  address: ParsedAddress,
  street: { name: string; points: GursPoint[] },
  signal: AbortSignal,
) {
  const { text, source, fullName } = address;
  const prefix = fullName.slice(0, -street.name.length).trim();
  const context = text
    .replace(source, prefix)
    .split(/[,()]/)
    .map((part) => part.trim())
    .filter(Boolean);
  const surroundingText = " " + context.join(" ") + " ";
  const local = street.points.filter(({ town, municipality }) =>
    [town, municipality].some((place) =>
      surroundingText.includes(" " + normalizeAddress(place) + " "),
    ),
  );

  if (local.length) return local;
  if (!context.length) return street.points;

  const longerName = prefix ? fullName : undefined;
  if (await hasConflictingPlace(context, longerName, signal)) return [];
  return street.points;
}

function formatAddress(point: GursPoint, houseNumber: string): SpinAddress {
  const { street, town, municipality, latitude, longitude } = point;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude))
    throw new Error("Missing GURS coordinates");
  const places = [...new Set([town, municipality])].filter(
    (place) => place !== street,
  );
  return {
    address: [street + " " + houseNumber, ...places].join(", "),
    latitude,
    longitude,
  };
}

async function lookup(
  text: string,
  signal: AbortSignal,
): Promise<SpinAddress[]> {
  const address = parseAddress(text);
  if (!address) return [];

  const { names, number, suffix } = address;
  const points = await findHouseNumbers(names, number, suffix, signal);
  const street = chooseStreet(names, points);
  if (!street) return [];

  const candidates = await resolveTown(address, street, signal);
  return candidates.map((point) => formatAddress(point, number + suffix));
}

export async function geocodeSpinAddress(
  location: string,
): Promise<SpinAddress[] | null> {
  const text = normalizeAddress(location);
  const cached = cache.get(text);
  if (cached) return cached;
  try {
    const result = await lookup(text, AbortSignal.timeout(10_000));
    if (cache.size >= 200) cache.delete(cache.keys().next().value!);
    cache.set(text, result);
    reportError(null);
    return result;
  } catch (error) {
    reportError(errorMessage(error));
    return null;
  }
}

export function spinDistanceMetres(a: SpinEvent, b: SpinAddress): number {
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
