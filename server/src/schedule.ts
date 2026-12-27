import { createErrorReporter, errorMessage } from "@/log";

// Run the next due work, and back off from 15 to 60 seconds on errors.
// Re-read the latest deadline after each run, including changes made while busy.
export function schedule<T extends { at: number }>(
  name: string,
  next: () => T | undefined,
  run: (work: T) => Promise<unknown>,
) {
  const report = createErrorReporter(name);
  let timer: ReturnType<typeof setTimeout>;
  let running: Promise<void> | undefined;
  let stopped = false;
  let failures = 0;
  let retryAt = 0;

  async function attempt(work: T) {
    try {
      await run(work);
      failures = 0;
      report(null);
    } catch (error) {
      if (stopped) return;
      retryAt = Date.now() + Math.min(60_000, 15_000 * 2 ** failures++);
      report(errorMessage(error));
    }
  }

  function wake() {
    if (stopped || running) return;
    clearTimeout(timer);
    const work = next();
    if (!work) return;
    const delay = Math.max(work.at, retryAt) - Date.now();
    timer = setTimeout(
      () => {
        running = attempt(work).finally(() => {
          running = undefined;
          wake();
        });
      },
      // The longest delay setTimeout supports. A longer one fires immediately.
      Math.min(2_147_483_647, Math.max(0, delay)),
    );
  }

  return {
    wake,
    stop() {
      stopped = true;
      clearTimeout(timer);
      return running;
    },
  };
}
