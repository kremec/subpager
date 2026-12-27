import type { SpinEvent } from "@shared/events";

export interface CatalogEntry {
  event: SpinEvent;
  hash: string;
}

export interface SpinCatalog {
  readonly reports: readonly CatalogEntry[];
  readonly revision: string;
}

export interface SpinRegions {
  value: { items: { naziv: string }[] }[];
}
