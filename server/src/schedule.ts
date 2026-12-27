// Re-read the latest deadline after each run, including changes made while busy.
export function schedule<T extends { at: number }>(
  next: () => T | undefined,
  run: (work: T) => Promise<void>,
) {
  let timer: ReturnType<typeof setTimeout>;
  let running: Promise<void> | undefined;
  let stopped = false;

  function wake() {
    if (stopped || running) return;
    clearTimeout(timer);
    const work = next();
    if (!work) return;
    const delay = Math.min(2_147_483_647, Math.max(0, work.at - Date.now()));
    timer = setTimeout(() => {
      running = run(work).finally(() => {
        running = undefined;
        wake();
      });
    }, delay);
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
