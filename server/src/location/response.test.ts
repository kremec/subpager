import { expect, test } from "bun:test";
import { parseLocationResult } from "./index";

test.each([
  ["TRZIN  TRZIN  LJUBLJANSKA CESTA 15C", "LJUBLJANSKA CESTA 15C"],
  ["RIBNICA DOLENJA VAS HUMEC 2", "HUMEC 2"],
])(
  "keeps destination %s unchanged and selects its source postal address",
  (location, address) => {
    expect(
      parseLocationResult(
        JSON.stringify({ location, address }),
        `NESREČA - ${location}.`,
      ),
    ).toEqual({ location, address });
  },
);

test.each([
  [
    "TRZIN LJUBLJANSKA CESTA 15C",
    "LJUBLJANSKA CESTA 15",
    "TRZIN LJUBLJANSKA CESTA 15C",
  ],
  [
    "TRZIN LJUBLJANSKA CESTA 15",
    "LJUBLJANSKA CESTA 15",
    "TRZIN LJUBLJANSKA CESTA 15C",
  ],
  [
    "TRZIN LJUBLJANSKA CESTA 15 C",
    "LJUBLJANSKA CESTA 15",
    "TRZIN LJUBLJANSKA CESTA 15 C",
  ],
  [
    "TRZIN LJUBLJANSKA CESTA 15C",
    "LJUBLJANSKA CESTA 15c",
    "TRZIN LJUBLJANSKA CESTA 15C",
  ],
  ["TRZIN LJUBLJANSKA CESTA 15C", "ESTA 15C", "TRZIN LJUBLJANSKA CESTA 15C"],
  [
    "TRZIN LJUBLJANSKA CESTA 15C",
    "GOLO 40",
    "TRZIN LJUBLJANSKA CESTA 15C, GOLO 40",
  ],
  ["TRZIN LJUBLJANSKA CESTA", "LJUBLJANSKA CESTA", "TRZIN LJUBLJANSKA CESTA"],
])(
  "rejects unsupported or truncated postal address %s / %s",
  (location, address, content) => {
    expect(() =>
      parseLocationResult(JSON.stringify({ location, address }), content),
    ).toThrow();
  },
);

test("allows a destination without a numbered address and requires both output fields", () => {
  expect(
    parseLocationResult(
      '{"location":"PRI HOFERJU","address":null}',
      "NESREČA PRI HOFERJU",
    ),
  ).toEqual({ location: "PRI HOFERJU", address: null });
  expect(() => parseLocationResult('{"location":null}', "KANAL 15")).toThrow();
  expect(() =>
    parseLocationResult('{"location":null,"address":"GOLO 40"}', "GOLO 40"),
  ).toThrow();
});

test("accepts a corrected complete house number after an earlier address sharing its prefix", () => {
  expect(
    parseLocationResult(
      '{"location":"GOLO 15","address":"GOLO 15"}',
      "NE GOLO 15C, PRAVI NASLOV GOLO 15.",
    ),
  ).toEqual({ location: "GOLO 15", address: "GOLO 15" });
});

test.each([
  ["BREZOVA CESTA IX/24B", "POŽAR - BREZOVA CESTA IX/24B"],
  ["OBRTNA CONA SEVER I /7", "ZBOR NA LOKACIJI OBRTNA CONA SEVER I /7."],
  ["POT NA BREG 7/B", "POMOČ - POT NA BREG 7/B."],
  ["POT NA BREG 7 / B", "POMOČ - POT NA BREG 7 / B."],
  ["POT NA BREG 7A", "POT NA BREG 7A-POMOČ REŠEVALCEM"],
])("accepts the complete source address %s", (address, content) => {
  expect(
    parseLocationResult(
      JSON.stringify({ location: address, address }),
      content,
    ),
  ).toEqual({ location: address, address });
});

test.each(["7/B", "7 / B", "7/12A", "7-C"])(
  "rejects an address truncated before the suffix in %s",
  (number) => {
    const address = "POT NA BREG 7";
    expect(() =>
      parseLocationResult(
        JSON.stringify({ location: address, address }),
        `POŽAR - POT NA BREG ${number}, KANAL 15`,
      ),
    ).toThrow("Postal address truncates a source word or house number suffix");
  },
);

test("accepts no destination but rejects invented or padded locations", () => {
  expect(
    parseLocationResult('{"location":null,"address":null}', "KANAL 15")
      .location,
  ).toBeNull();
  expect(() =>
    parseLocationResult(
      '{"location":"OŠ Golo","address":null}',
      "GORI V ŠOLI GOLO.",
    ),
  ).toThrow();
  expect(() =>
    parseLocationResult('{"location":" GOLO ","address":null}', " GOLO "),
  ).toThrow();
});
