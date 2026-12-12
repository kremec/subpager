import { isRegion, type Region } from "../../shared/message-filters";

// Exact fire association labels in the existing RIC directory. A receiver's
// location and the address in a page don't identify the paged unit's ReCO.
const associations: Record<string, Region> = {
  "Bled Bohinj": "Kranj",
  Brezovica: "Ljubljana",
  "Brezovica pri Ljubljani": "Ljubljana",
  Brežice: "Brežice",
  Cerknica: "Postojna",
  Dobrepolje: "Ljubljana",
  "Dol Dolsko": "Ljubljana",
  Dolomiti: "Ljubljana",
  Domžale: "Ljubljana",
  Grosuplje: "Ljubljana",
  Horjul: "Ljubljana",
  Hrastnik: "Trbovlje",
  "IG pri Ljubljani": "Ljubljana",
  "Ivančna Gorica": "Ljubljana",
  Kamnik: "Ljubljana",
  Kokra: "Kranj",
  Komenda: "Ljubljana",
  "Kočevje GZ Kostel": "Ljubljana",
  Kočevje: "Ljubljana",
  Krško: "Brežice",
  Litija: "Ljubljana",
  Ljubljana: "Ljubljana",
  Logatec: "Ljubljana",
  "Loška dolina": "Postojna",
  "Loški Potok": "Ljubljana",
  Lukovica: "Ljubljana",
  "MO Kranj": "Kranj",
  Medvode: "Ljubljana",
  Mengeš: "Ljubljana",
  Moravče: "Ljubljana",
  "Novo mesto": "Novo mesto",
  Radovljica: "Kranj",
  Ribnica: "Ljubljana",
  Sevnica: "Brežice",
  Sežana: "Postojna",
  Trbovlje: "Trbovlje",
  Trebnje: "Novo mesto",
  "Velike Lašče": "Ljubljana",
  Vodice: "Ljubljana",
  Vrhnika: "Ljubljana",
  "Zagorje ob Savi": "Trbovlje",
  "Škofja Loka": "Kranj",
  Škofljica: "Ljubljana",
  "Šmartno pri Litiji": "Ljubljana",
};

export function dispatchRegion(
  unitName?: string,
  assigned?: unknown,
): Region | undefined {
  if (assigned !== undefined) return isRegion(assigned) ? assigned : undefined;
  if (!unitName) return;
  if (unitName === "GPO Sodražica") return "Ljubljana";
  let region: Region | undefined;
  for (const part of unitName.split(" / ")) {
    const name = part
      .split(" - ")
      .at(-1)
      ?.match(/^GZ (.+)$/)?.[1];
    if (!name || !Object.hasOwn(associations, name)) return;
    const match = associations[name];
    const alias = part.match(/^GZ (.+?) - /)?.[1];
    if (
      alias &&
      Object.hasOwn(associations, alias) &&
      associations[alias] !== match
    )
      return;
    if (region && region !== match) return;
    region = match;
  }
  return region;
}
