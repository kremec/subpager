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

export function regionOf(unit: { region?: string }): Region {
  return regions.find((region) => region === unit.region) ?? "unknown";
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
