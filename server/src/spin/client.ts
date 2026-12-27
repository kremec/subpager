import { parseSpinDetail, parseSpinFeed } from "@/spin/feed";
import type { SpinRegions } from "@/types/spin/catalog";

const publicApi = "https://spin3.sos112.si/api/javno";

async function get(url: string, signal: AbortSignal) {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`SPIN HTTP ${response.status}`);
  }
  return response;
}

export async function fetchFeed(url: string, signal: AbortSignal) {
  const response = await get(url, signal);
  return parseSpinFeed(await response.text());
}

export async function fetchDetail(id: string, signal: AbortSignal) {
  const response = await get(`${publicApi}/lokacija/${id}`, signal);
  return parseSpinDetail(await response.json());
}

export async function fetchMunicipalities(signal: AbortSignal) {
  const response = await get(`${publicApi}/odObmocje`, signal);
  const { value }: SpinRegions = await response.json();
  const municipalities = new Set(
    value
      .flatMap((region) =>
        region.items.map((item) => item.naziv.trim().toLowerCase()),
      )
      .filter(Boolean),
  );
  if (!municipalities.size) throw new Error("Empty SPIN municipality catalog");
  return municipalities;
}
