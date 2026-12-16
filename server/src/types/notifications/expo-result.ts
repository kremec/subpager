export enum ExpoStatus {
  OK = "ok",
  ERROR = "error",
}

export interface ExpoResult {
  status: ExpoStatus;
  details?: { error?: string };
}
