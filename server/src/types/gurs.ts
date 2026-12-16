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
