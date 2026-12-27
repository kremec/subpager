import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { logInfo } from "@/log";

export async function recoverUsb() {
  const { stdout } = await promisify(execFile)(
    "doas",
    [
      "-n",
      "/usr/bin/timeout",
      "-s",
      "TERM",
      "-k",
      "2",
      "8",
      "/usr/local/bin/bun",
      "--cwd=/",
      "--no-env-file",
      "--config=/dev/null",
      "/usr/local/lib/subpager/recover-usb.ts",
    ],
    { cwd: "/", maxBuffer: 4096 },
  );
  if (stdout.trim()) logInfo(stdout.trim());
}
