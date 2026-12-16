import type { Region } from "@shared/event-filters";

// One-time conversion of the legacy directory. Not used for new imports.
// URSZR coverage and the Gorenjska activation plan are linked in server/README.md.
const labels: Partial<Record<Region, string[]>> = {
  Brežice: ["GZ Brežice", "GZ Krško", "GZ Sevnica"],
  Kranj: [
    "GZ Bled Bohinj",
    "GZ Kokra",
    "GZ MO Kranj",
    "GZ Radovljica",
    "GZ Škofja Loka",
    "PRS Bled (Potapljači)",
    "PRS Kranj (Potapljači)",
  ],
  Ljubljana: [
    "GZ Brezovica",
    "GZ Brezovica pri Ljubljani",
    "GZ Dobrepolje",
    "GZ Dol Dolsko",
    "GZ Dolomiti",
    "GZ Domžale",
    "GZ Grosuplje",
    "GZ Horjul",
    "GZ IG pri Ljubljani",
    "GZ Ivančna Gorica",
    "GZ Kamnik",
    "GZ Komenda",
    "GZ Kostel",
    "GZ Dol pri Ljubljani",
    "GZ Ig",
    "GZ Ljubljana 1",
    "GZ Ljubljana 2",
    "GPO Vrhnika & Log",
    "GPO Borovnica",
    "GZ Kočevje",
    "GZ Litija",
    "GZ Ljubljana",
    "GZ Logatec",
    "GZ Loški Potok",
    "GZ Lukovica",
    "GZ Medvode",
    "GZ Mengeš",
    "GZ Moravče",
    "GZ Ribnica",
    "GZ Velike Lašče",
    "GZ Vodice",
    "GZ Vrhnika",
    "GZ Škofljica",
    "GZ Šmartno pri Litiji",
    "GPO Sodražica",
  ],
  "Novo mesto": ["GZ Novo mesto", "GZ Trebnje"],
  Postojna: ["GZ Cerknica", "GZ Loška dolina", "GZ Sežana"],
  Trbovlje: ["GZ Hrastnik", "GZ Trbovlje", "GZ Zagorje ob Savi"],
};

const byLabel = new Map<string, Region>();
for (const [region, names] of Object.entries(labels))
  for (const name of names) byLabel.set(name.toLowerCase(), region as Region);

export function legacyRegion(unitName: string): Region {
  const regions = new Set<Region>();
  for (const unit of unitName.split(" / ")) {
    const parts = unit
      .split(/ - | (?=GZ )/)
      .filter((part) => /^(GZ|GPO|PRS) /i.test(part));
    if (!parts.length) return "unknown";
    for (const part of parts)
      regions.add(
        byLabel.get(part.toLowerCase().replace(/\?+$/, "")) ?? "unknown",
      );
  }
  return regions.size === 1 ? [...regions][0]! : "unknown";
}
