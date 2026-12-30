import { tileKey, TILE_ZOOM } from '@av/contracts/airspace';
import { AIRSPACE_TAG } from './airspace-release';

let presence: Promise<ReadonlySet<number>> | null = null, presenceFailed = false, forget: ReturnType<typeof setTimeout> | undefined;
/** Tiles the release holds (`tiles.json`); a tile it lacks is empty sea. A failed read is retried after 30 s, or at once after `resetAirspacePresence`. */
const held = () => presence ??= fetch(`/airspace/${AIRSPACE_TAG}/tiles.json`).then(response => {
  if (!response.ok) throw new Error(`airspace tiles.json ${response.status}`);
  return response.json() as Promise<number[]>;
}).then(keys => new Set(keys), error => { presenceFailed = true; clearTimeout(forget); forget = setTimeout(resetAirspacePresence, 30_000); throw error; });

/** Lets the next read fetch `tiles.json` again if the last one failed (the network is back). */
export function resetAirspacePresence(): void {
  if (!presenceFailed) return;
  clearTimeout(forget);
  presence = null; presenceFailed = false;
}

/** The z7 tile `x`/`y` of the deployed release, or null where it holds none. */
export async function airspaceTile(x: number, y: number, signal?: AbortSignal): Promise<ArrayBuffer | null> {
  if (!AIRSPACE_TAG || !(await held()).has(tileKey(x, y))) return null;
  const response = await fetch(`/airspace/${AIRSPACE_TAG}/${TILE_ZOOM}/${x}/${y}.pbf`, { signal });
  if (!response.ok) throw new Error(`airspace tile ${response.status}`);
  return response.arrayBuffer();
}
