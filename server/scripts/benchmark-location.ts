import { parseLocationResult, requestLocationOutput } from "../src/location";

// Invented messages based on failure modes, never copied from Firestore.
const cases = [
  [
    "motorway segment",
    "AC TREBNJE VZHOD - BIČ, SMER LJUBLJANA, GORI VOZILO.",
    "AC TREBNJE VZHOD - BIČ, SMER LJUBLJANA",
    null,
  ],
  [
    "municipality and street",
    "VODA NA CESTI - MEDVODE, VAŠE, POT OB SAVI.",
    "MEDVODE, VAŠE, POT OB SAVI",
    null,
  ],
  [
    "offset from a postal address",
    "AVTO V JARKU, 40 M ZA HIŠO STARA POT 31B PROTI MOSTU.",
    "40 M ZA HIŠO STARA POT 31B PROTI MOSTU",
    "STARA POT 31B",
  ],
  [
    "slash before the house number",
    "POŽAR - OBRTNA CONA SEVER II /19B, KANAL 11.",
    "OBRTNA CONA SEVER II /19B",
    "OBRTNA CONA SEVER II /19B",
  ],
  [
    "slash in the house number",
    "ZAHTEVA ZA POMOČ - BOROVA POT 16 / A, 2. NADSTROPJE.",
    "BOROVA POT 16 / A",
    "BOROVA POT 16 / A",
  ],
  [
    "personal name before an address",
    "ODPIRANJE VRAT, STANOVALEC NOVAK JOŽE, KOSTANJEVA ULICA 8.",
    "KOSTANJEVA ULICA 8",
    "KOSTANJEVA ULICA 8",
  ],
  [
    "assembly point without an incident scene",
    "ISKANJE POGREŠANE OSEBE. ZBOR: GASILSKI DOM ZGORNJA VAS.",
    "GASILSKI DOM ZGORNJA VAS",
    null,
  ],
  [
    "exercise at a named venue",
    "VAJA EVAKUACIJE - VRTEC JELŠA 2026 - VAJA.",
    "VRTEC JELŠA",
    null,
  ],
  [
    "test-card address",
    "TESTNA KARTICA ZA PREVERJANJE POZIVNIKOV - SREDNJA POT 22. NE IZVAJAJ.",
    null,
    null,
  ],
  [
    "coordinates without a postal address",
    "GORI ŽIVA MEJA, KOORDINATE 46.15508 14.61725, KANAL 52.",
    "46.15508 14.61725",
    null,
  ],
  [
    "two equally plausible destinations",
    "PRIJAVA POŽARA, MOŽNA NASLOVA: POT NA POLJE 5 ALI MLINSKA CESTA 16.",
    null,
    null,
  ],
  [
    "a corrected destination",
    "PREKLIC NASLOVA VRH 12A, PRAVI NASLOV VRH 12.",
    "VRH 12",
    "VRH 12",
  ],
] as const;

const key = process.env.OPENAI_BENCHMARK_API_KEY;
if (!key) throw new Error("Set OPENAI_BENCHMARK_API_KEY for this benchmark");
const prompt = Bun.argv[2] ? await Bun.file(Bun.argv[2]).text() : undefined;
let passed = 0;
for (const [label, content, location, address] of cases) {
  try {
    const output = await requestLocationOutput(
      content,
      key,
      undefined,
      fetch,
      prompt,
    );
    const actual = parseLocationResult(output, content);
    if (actual.location === location && actual.address === address) {
      passed++;
      continue;
    }
    console.error(
      `${label}: expected ${JSON.stringify({ location, address })}; got ${JSON.stringify(actual)}`,
    );
  } catch (error) {
    console.error(
      `${label}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
console.log(`${passed}/${cases.length} exact location and address results`);
if (passed !== cases.length) process.exitCode = 1;
