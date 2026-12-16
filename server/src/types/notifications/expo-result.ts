export enum ExpoStatus {
  OK = "ok",
  ERROR = "error",
}

export interface ExpoResult {
  status: ExpoStatus;
  id?: string;
  details?: { error?: string };
}
