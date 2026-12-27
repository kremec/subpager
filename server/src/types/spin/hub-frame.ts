export type HubStep = "handshake" | "connection" | "subscription";

export interface HubFrame {
  type?: number;
  target?: string;
  invocationId?: string;
  error?: unknown;
  result?: unknown;
  arguments?: { lokacijaId?: number | string }[];
}
