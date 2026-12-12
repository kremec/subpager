import { expect, test } from "bun:test";
import { dispatchRegion } from "./dispatch-region";

test("catalog overrides take precedence over association labels and ambiguous names stay unassigned", () => {
  expect(dispatchRegion("PGD Example - GZ Sežana")).toBe("Postojna");
  expect(dispatchRegion("GZ Loški Potok")).toBe("Ljubljana");
  expect(dispatchRegion("GZ Loški Potok - GZ Loška dolina")).toBeUndefined();
  expect(
    dispatchRegion("PGD A - GZ Grosuplje / PGD B - GZ Trebnje"),
  ).toBeUndefined();
  expect(dispatchRegion("PGD A - GZ Kamnik / PGD B - GZ Domžale")).toBe(
    "Ljubljana",
  );
  expect(dispatchRegion("PGD Kranj")).toBeUndefined();
  expect(dispatchRegion("GZ Ljubljana", "unknown")).toBe("unknown");
  expect(dispatchRegion("GZ Ljubljana", "Celje")).toBe("Celje");
});
