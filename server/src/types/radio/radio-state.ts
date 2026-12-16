export enum RadioStatus {
  STOPPED = "stopped",
  STARTING = "starting",
  RUNNING = "running",
  RESTARTING = "restarting",
}

export interface RadioState {
  state: RadioStatus;
  error: string | null;
  lastAudioAt: string | null;
  restartCount: number;
}
