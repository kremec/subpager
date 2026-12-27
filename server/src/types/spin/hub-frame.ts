// SignalR JSON wire values.
export enum HubMessage {
  INVOCATION = 1,
  COMPLETION = 3,
  PING = 6,
  CLOSE = 7,
}

export enum HubPhase {
  HANDSHAKE = "handshake",
  CONNECTION = "connection",
  SUBSCRIPTION = "subscription",
  READY = "ready",
}

export interface HubFrame {
  type?: number;
  target?: string;
  invocationId?: string;
  error?: unknown;
  result?: unknown;
  arguments?: { lokacijaId?: number | string }[];
}
