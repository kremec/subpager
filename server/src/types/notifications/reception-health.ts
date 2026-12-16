export enum HealthAlert {
  AUDIO = "audio",
  OFFLINE = "offline",
  RECOVERED = "recovered",
}

export interface ReceptionHealth {
  outageSince: number | null;
  notified: false | HealthAlert.AUDIO | HealthAlert.OFFLINE;
  pushJobIds?: string[];
}
