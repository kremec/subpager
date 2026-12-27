import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { logInfo } from "@/log";

// The box's doas policy allows exactly these arguments.
const command =
  "-n /usr/bin/timeout -s TERM -k 2 8 /usr/local/bin/bun --cwd=/ --no-env-file --config=/dev/null /usr/local/lib/subpager/recover-usb.ts";

export async function recoverUsb() {
  if (process.env.SUBPAGER_USB_RECOVERY !== "1") return;
  const options = { cwd: "/" };
  const { stdout } = await promisify(execFile)(
    "doas",
    command.split(" "),
    options,
  );
  if (stdout) logInfo(stdout.trim());
}
