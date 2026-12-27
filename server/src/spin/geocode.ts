import { createErrorReporter } from "@/log";
import {
  findHouseNumbers,
  isRegisteredPlace,
  normalizeAddress,
} from "@/spin/gurs";
import type { SpinAddress } from "@/types/spin/address";
import type { SpinEvent } from "@shared/events";

const cache = new Map<string, SpinAddress[]>();
const report = createErrorReporter("GURS address lookup");

function parseAddress(text: string) {
  const match =
    /(?:^|, *)(([a-z0-9. -]+?) \/?(\d{1,4})([a-z]| [a-z](?=,|$))?)(?=,|$| ([a-z. ()-]+)$)/.exec(
      text,
    );
  if (!match) return;
  const [, source, rawName, number, rawSuffix, note] = match;
  // Don't mistake a house suffix or distance for a note. "v" means "in".
  if (note && !note.startsWith("v ") && /^(?:[a-z]|km)\b/.test(note)) return;

  const fullName = rawName!.trim();
  const suffix = rawSuffix?.trim() ?? "";
  const words = fullName.split(" ").slice(-5);
  const names = words.map((_, i) => words.slice(i).join(" "));
  return { source: source!, fullName, names, number: number!, suffix };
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

async function lookup(
  text: string,
  signal: AbortSignal,
): Promise<SpinAddress[]> {
  const address = parseAddress(text);
  if (!address) return [];
  const { source, fullName, names, number, suffix } = address;
  const points = await findHouseNumbers(names, number, suffix, signal);

  // Prefer "Nova vas" over "Vas", then use a stated town to disambiguate.
  const name = names.find((candidate) =>
    points.some(({ street }) => normalizeAddress(street) === candidate),
  );
  if (!name) return [];
  const exact = points.filter(
    ({ street }) => normalizeAddress(street) === name,
  );

  const prefix = fullName.slice(0, -name.length).trim();
  const context = text
    .replace(source, prefix)
    .split(/[,()]/)
    .map((part) => part.trim())
    .filter(Boolean);
  const surroundingText = " " + context.join(" ") + " ";
  const local = exact.filter(({ town, municipality }) =>
    [town, municipality].some((place) =>
      surroundingText.includes(" " + normalizeAddress(place) + " "),
    ),
  );

  if (!local.length && context.length) {
    const longerName = prefix ? fullName : undefined;
    if (await hasConflictingPlace(context, longerName, signal)) return [];
  }
  const candidates = local.length ? local : exact;
  return candidates.map(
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
  const text = normalizeAddress(location);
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
