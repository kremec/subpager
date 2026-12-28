export const regions = [
  "Brežice",
  "Celje",
  "Koper",
  "Kranj",
  "Ljubljana",
  "Maribor",
  "Murska Sobota",
  "Nova Gorica",
  "Novo mesto",
  "Postojna",
  "Ptuj",
  "Slovenj Gradec",
  "Trbovlje",
  "unknown",
] as const;

export type Region = (typeof regions)[number];

export function isRegion(value: unknown): value is Region {
  return regions.some((region) => region === value);
}

export function regionOf(unit: { region?: string }): Region {
  return isRegion(unit.region) ? unit.region : "unknown";
}

interface ContentPreferences {
  showTestEvents?: boolean;
  showVajaEvents?: boolean;
}

export function showsContent(content: string, preferences: ContentPreferences) {
  const { showTestEvents = true, showVajaEvents = true } = preferences;
  if (showTestEvents && showVajaEvents) return true;
  const text = content.toLowerCase();
  return (
    (showTestEvents || !text.includes("test")) &&
    (showVajaEvents || !text.includes("vaja"))
  );
}
