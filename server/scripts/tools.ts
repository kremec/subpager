import { isRegion } from "../../shared/event-filters";
import { initConfig, loadConfig } from "../src/config";
import { FirebaseBackend } from "../src/firebase";
import {
  deleteEvent,
  refreshEventUnitNames,
  syncRicUnits,
  type RicUnit,
} from "./admin";
import { isObject, isRic } from "../src/validation";
import { unlinkSpinEvent } from "../src/spin";

async function withFirebase<T>(run: (client: FirebaseBackend) => Promise<T>) {
  const client = await FirebaseBackend.open((await loadConfig()).firebase);
  try {
    return await run(client);
  } finally {
    await client.db.terminate();
  }
}

async function readUnits(path: string) {
  const value: unknown = await Bun.file(path).json();
  if (
    !Array.isArray(value) ||
    value.some(
      (unit) =>
        !isObject(unit) ||
        !isRic(unit.ric) ||
        typeof unit.unitName !== "string" ||
        !unit.unitName.trim() ||
        (unit.region !== undefined && !isRegion(unit.region)),
    )
  )
    throw new Error(
      "Mappings must be an array of {ric, unitName, region?} with valid ReCO names",
    );
  const units = value as RicUnit[];
  if (new Set(units.map((unit) => unit.ric)).size !== units.length)
    throw new Error("Mappings contain duplicate RICs");
  return units;
}

const [command, arg, label] = Bun.argv.slice(2);
switch (command) {
  case "init":
    console.log(await initConfig());
    break;
  case "member:approve":
  case "member:revoke": {
    if (!arg || !/^[A-Za-z0-9_-]{1,128}$/.test(arg))
      throw new Error(`Usage: bun run ${command} DEVICE_UID [LABEL]`);
    const approved = command === "member:approve";
    const name = label?.trim();
    await withFirebase(({ db }) =>
      db
        .collection("users")
        .doc(arg)
        .set({ approved, ...(name && { label: name }) }, { merge: true }),
    );
    console.log(
      `${approved ? "Approved" : "Revoked"} ${arg} for history and notifications.`,
    );
    break;
  }
  case "member:list": {
    const devices = await withFirebase(({ db }) =>
      db.collection("users").get(),
    );
    for (const device of devices.docs)
      console.log(
        `${device.id}\t${device.get("label") ?? ""}\t${device.get("approved") === true ? "approved" : "revoked"}\t${device.get("expoPushToken") ? "push enabled" : "push disabled"}`,
      );
    break;
  }
  case "ric:sync": {
    if (!arg || label)
      throw new Error("Usage: bun run ric:sync FILE | --refresh");
    const units = arg === "--refresh" ? undefined : await readUnits(arg);
    const updated = await withFirebase(({ db }) =>
      units ? syncRicUnits(db, units) : refreshEventUnitNames(db),
    );
    console.log(`RIC mappings: refreshed ${updated} events.`);
    break;
  }
  case "spin:unlink": {
    if (!arg || !/^[A-Za-z0-9_-]+$/.test(arg))
      throw new Error("Usage: bun run spin:unlink EVENT_ID");
    const removed = await withFirebase((client) =>
      unlinkSpinEvent(client.db, arg),
    );
    console.log(
      removed
        ? "SPIN link removed; recent pager queued for rematching."
        : "Pager has no SPIN link.",
    );
    break;
  }
  case "event:delete":
    if (!arg || !/^[A-Za-z0-9_-]+$/.test(arg))
      throw new Error("Usage: bun run event:delete EVENT_ID");
    await withFirebase(({ db }) => deleteEvent(db, arg));
    console.log("Pager deleted; its deletion will sync to cached phones.");
    break;
  default:
    throw new Error("Unknown command. Run bun run to list commands.");
}
