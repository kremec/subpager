export interface GursHouseNumber {
  geometry: { coordinates: [number, number] };
  properties: {
    ULICA_NAZIV: string | null;
    NASELJE_NAZIV: string;
    OBCINA_NAZIV: string;
    HS_STEVILKA: number;
    HS_DODATEK: string | null;
  };
}
