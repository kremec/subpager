export type GursPlaceLayer = "NASELJA" | "OBCINE" | "ULICE";

export interface GursQuery {
  layer: "NASLOVI_HS" | GursPlaceLayer;
  fields: string;
  filter: string;
  signal: AbortSignal;
}

export interface GursPoint {
  street: string;
  town: string;
  municipality: string;
  latitude: number;
  longitude: number;
}

export interface GursFeature<T> {
  properties: T;
  geometry: { coordinates: [number, number] };
}

export interface GursHouseNumber {
  ULICA_NAZIV: string | null;
  NASELJE_NAZIV: string;
  OBCINA_NAZIV: string;
  HS_STEVILKA: number;
  HS_DODATEK: string | null;
}
