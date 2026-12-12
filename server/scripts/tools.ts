import { isRegion } from "../../shared/message-filters";
import { dirname, join, resolve } from "node:path";
import { loadConfig, initConfig } from "../src/config";
import { RadioReceiver, replayWav, surveyGains } from "../src/radio";
import { parseDecoderLine, type Page } from "../src/radio/decoder";
import { FirebaseBackend, type RicUnit } from "../src/firebase";
import { isObject, isRic } from "../src/radio/decoder";
import { unlinkSpinEvent } from "../src/spin";

export async function setup(configureUsb = false) {
  const install =
    process.platform === "win32"
      ? [
          "powershell.exe",
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          resolve(import.meta.dir, "setup.ps1"),
        ]
      : [
          "bash",
          resolve(import.meta.dir, "setup.sh"),
          ...(configureUsb ? ["--configure-usb"] : []),
        ];
  const child = Bun.spawn(install, {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  const code = await child.exited;
  if (code !== 0) throw new Error(`Radio installation failed (${code})`);
  if (
    !(await Bun.file(process.env.SUBPAGER_CONFIG ?? "./config.json").exists())
  )
    console.log(`Created ${await initConfig()}`);
  console.log(
    "Run bun run doctor after connecting the receiver. See README.md for driver-specific steps.",
  );
}

export async function doctor() {
  const config = await loadConfig();
  let active: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined;
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    active?.kill("SIGKILL");
  };
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    let failed = false;
    for (const [name, path] of [
      ["rtl_fm", config.radio.rtlFmPath],
      ["multimon-ng", config.radio.multimonPath],
    ] as const) {
      const found =
        path.includes("/") || path.includes("\\")
          ? await Bun.file(path).exists()
          : !!Bun.which(path);
      console.log(`${name}: ${found ? path : "NOT INSTALLED"}`);
      failed ||= !found;
    }
    console.log(
      `Frequency: ${config.radio.frequencyHz} Hz, gain: ${config.radio.gain}, PPM: ${config.radio.ppm}`,
    );
    console.log(`Outbox: ${config.outbox}; clips: ${config.clips.directory}`);
    if (!failed && !cancelled) {
      const decoder = (active = Bun.spawn(
        [config.radio.multimonPath, "--help"],
        {
          stdout: "pipe",
          stderr: "pipe",
          timeout: 10000,
          killSignal: "SIGKILL",
        },
      ));
      const [stdout, stderr] = await Promise.all([
        new Response(decoder.stdout).text(),
        new Response(decoder.stderr).text(),
        decoder.exited,
      ]);
      const help = stdout + stderr;
      if (cancelled) return;
      if (!help.includes("--json")) {
        console.error(
          "Decoder does not advertise --json; install multimon-ng 1.6.1.",
        );
        failed = true;
      }
    }
    if (cancelled) return;
    const rtlFm = Bun.which(config.radio.rtlFmPath) ?? config.radio.rtlFmPath;
    const rtlSdr = join(
      dirname(rtlFm),
      process.platform === "win32" ? "rtl_sdr.exe" : "rtl_sdr",
    );
    if (await Bun.file(rtlSdr).exists()) {
      if (cancelled) return;
      console.log(
        "Checking USB/tuning with a finite 4096-sample I/Q capture. Stop the server first so it releases the dongle.",
      );
      const result = (active = Bun.spawn(
        [
          rtlSdr,
          "-d",
          config.radio.device,
          "-f",
          String(config.radio.frequencyHz),
          "-s",
          "1024000",
          "-n",
          "4096",
          "-",
        ],
        {
          stdout: "pipe",
          stderr: "pipe",
          timeout: 10000,
          killSignal: "SIGKILL",
        },
      ));
      const [exit, samples, stderr] = await Promise.all([
        result.exited,
        new Response(result.stdout).arrayBuffer(),
        new Response(result.stderr).text(),
      ]);
      if (cancelled) return;
      console.log(stderr.trim());
      const ok = exit === 0 && samples.byteLength === 8192;
      console.log(
        `USB sample check: ${ok ? "passed" : "FAILED"} (${samples.byteLength} bytes, exit ${exit})`,
      );
      failed ||= !ok;
    } else {
      console.error("rtl_sdr is unavailable; USB access has not been checked.");
      failed = true;
    }
    if (failed) process.exitCode = 1;
    console.log(
      "This checks tools and USB only. A received known call is required to verify RF settings.",
    );
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    if (active && active.exitCode === null) active.kill("SIGKILL");
    await active?.exited;
    if (cancelled) process.exitCode = 130;
  }
}

export async function calibrate(
  secondsValue?: string,
  output = "./data/gain-survey.json",
) {
  const config = await loadConfig();
  const seconds = duration(secondsValue, 120);
  const reportPath = resolve(output);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    const report = await surveyGains({
      ...config.radio,
      durationSeconds: seconds,
      reportPath,
      onLog: console.log,
      signal: controller.signal,
    });
    console.log(report.conclusion);
    console.log(`Saved survey: ${reportPath}`);
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}

export async function record(
  output = "./data/manual.wav",
  secondsValue?: string,
) {
  const config = await loadConfig();
  const seconds = duration(secondsValue, 60);
  const receiver = new RadioReceiver({ ...config.radio, onLog: console.log });
  const stop = () => {
    void receiver.stop();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await receiver.start();
    const clip = await receiver.recordWav(resolve(output), seconds * 1000);
    console.log(`Saved ${clip.bytes} bytes to ${clip.path}`);
  } finally {
    await receiver.stop();
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

export async function replay(filePath?: string) {
  const config = await loadConfig();
  if (!filePath) throw new Error("Usage: bun run replay FILE");
  let count = 0;
  const consume = (call: Page) => {
    console.log(JSON.stringify(call));
    count++;
  };
  if (filePath.toLowerCase().endsWith(".wav"))
    await replayWav(resolve(filePath), config.radio, consume);
  else {
    const file = Bun.file(filePath);
    if (file.size > 16 * 1024 * 1024)
      throw new Error("JSONL fixture exceeds 16 MiB");
    for (const line of (await file.text()).split(/\r?\n/)) {
      if (!line.trim()) continue;
      const call = parseDecoderLine(line);
      if (!call) throw new Error("Invalid POCSAG JSONL record");
      consume(call);
    }
  }
  console.log(`Replayed ${count} decoded calls. Push alerts were disabled.`);
}

async function cloudClient() {
  const config = await loadConfig();
  return { client: await FirebaseBackend.open(config.firebase) };
}

export async function setMember(
  uid: string | undefined,
  approved: boolean,
  label?: string,
) {
  if (!uid || !/^[A-Za-z0-9_-]{1,128}$/.test(uid))
    throw new Error(
      `Usage: bun run member:${approved ? "approve" : "revoke"} DEVICE_UID [LABEL]`,
    );
  const { client } = await cloudClient();
  try {
    await client.setMember(uid, approved, label);
  } finally {
    await client.db.terminate();
  }
  console.log(
    `${approved ? "Approved" : "Revoked"} ${uid} for history and notifications.`,
  );
}

export async function listMembers() {
  const { client } = await cloudClient();
  try {
    for (const device of await client.devices())
      console.log(
        `${device.uid}\t${device.label ?? ""}\t${device.approved ? "approved" : "revoked"}\t${device.expoPushToken ? "push enabled" : "push disabled"}`,
      );
  } finally {
    await client.db.terminate();
  }
}

export async function syncRicUnits(filePath?: string) {
  if (!filePath) throw new Error("Usage: bun run ric:sync MAPPINGS_JSON_FILE");
  const value: unknown = await Bun.file(resolve(filePath)).json();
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
  const { client } = await cloudClient();
  try {
    const updated = await client.syncRicUnits(units);
    console.log(
      `RIC mappings: synchronized ${units.length}; refreshed ${updated} events.`,
    );
  } finally {
    await client.db.terminate();
  }
}

export async function refreshEventUnitNames() {
  const { client } = await cloudClient();
  try {
    const updated = await client.refreshEventUnitNames();
    console.log(`RIC mappings: refreshed ${updated} events.`);
  } finally {
    await client.db.terminate();
  }
}

export async function unlinkSpin(messageId?: string) {
  if (!messageId || !/^[A-Za-z0-9_-]+$/.test(messageId))
    throw new Error("Usage: bun run spin:unlink MESSAGE_ID");
  const { client } = await cloudClient();
  try {
    const removed = await unlinkSpinEvent(client.db, messageId);
    console.log(
      removed
        ? "SPIN link removed; recent pager queued for rematching."
        : "Pager has no SPIN link.",
    );
  } finally {
    await client.db.terminate();
  }
}

export async function deleteMessage(messageId?: string) {
  if (!messageId) throw new Error("Usage: bun run message:delete MESSAGE_ID");
  const { client } = await cloudClient();
  try {
    await client.deleteMessage(messageId);
    console.log("Pager deleted; its deletion will sync to cached phones.");
  } finally {
    await client.db.terminate();
  }
}

function duration(value: string | undefined, fallback: number) {
  const seconds = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 3600)
    throw new Error("Seconds must be between 1 and 3600");
  return seconds;
}
