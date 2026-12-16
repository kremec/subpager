export const dispatchRegions = [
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
] as const;

export const regions = [...dispatchRegions, "unknown"] as const;
export type Region = (typeof regions)[number];

// Older clients could disable the fallback for unmapped units.
export function withoutUnknownRegion(values: Region[]): Region[] {
  return values.filter((region) => region !== "unknown");
}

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
  const text = content.toLowerCase();
  return (
    (preferences.showTestEvents !== false || !text.includes("test")) &&
    (preferences.showVajaEvents !== false || !text.includes("vaja"))
  );
}
