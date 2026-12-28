export function logInfo(message: string) {
  console.log(`${new Date().toISOString()} INFO ${message}`);
}

export function logError(message: string) {
  console.error(`${new Date().toISOString()} ERROR ${message}`);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Log a repeating error once every five minutes, and its recovery (null).
export function createErrorReporter(label: string) {
  let previous: string | null = null;
  let loggedAt = 0;
  return (error: string | null) => {
    const now = Date.now();
    const repeated = error === previous;
    if (repeated && (error === null || now - loggedAt < 300_000)) return;
    if (error === null) logInfo(`${label} recovered`);
    else logError(`${label}: ${error}`);
    previous = error;
    loggedAt = now;
  };
}
