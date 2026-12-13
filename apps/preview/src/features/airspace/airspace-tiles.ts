import { tileKey, TILE_ZOOM } from './airspace-format';
import { AIRSPACE_TAG } from './airspace-release';

let presence: Promise<ReadonlySet<number>> | null = null;
/** Tiles the release holds (`tiles.json`); a tile it lacks is empty sea. A failed read is retried after 30 s. */
const held = () => presence ??= fetch(`/airspace/${AIRSPACE_TAG}/tiles.json`).then(response => {
  if (!response.ok) throw new Error(`airspace tiles.json ${response.status}`);
  return response.json() as Promise<number[]>;
}).then(keys => new Set(keys), error => { setTimeout(() => { presence = null; }, 30_000); throw error; });

/** The z7 tile `x`/`y` of the deployed release, or null where it holds none. */
export async function airspaceTile(x: number, y: number, signal?: AbortSignal): Promise<ArrayBuffer | null> {
  if (!(await held()).has(tileKey(x, y))) return null;
  const response = await fetch(`/airspace/${AIRSPACE_TAG}/${TILE_ZOOM}/${x}/${y}.pbf`, { signal });
  if (!response.ok) throw new Error(`airspace tile ${response.status}`);
  return response.arrayBuffer();
}
