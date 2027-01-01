import { tileKey, TILE_ZOOM } from '@av/contracts/airspace';
import { DEVICE_HEADER } from '@av/packs/reply';
import { AIRSPACE_TAG } from './airspace-release';

interface Presence {
  readonly keys: ReadonlySet<number>;
  readonly stale: boolean;
}

let presence: Promise<Presence> | null = null, forget: ReturnType<typeof setTimeout> | undefined;
/** Keep a failed or superseded index for one batch of reads. Only a current index can confirm an empty tile. */
function retryLater(): void {
  forget = setTimeout(resetAirspacePresence, 30_000);
}

async function readPresence(): Promise<Presence> {
  try {
    const response = await fetch(`/airspace/${AIRSPACE_TAG}/tiles.json`);
    if (!response.ok) throw new Error(`airspace tiles.json ${response.status}`);
    const keys = new Set(await response.json() as number[]);
    const stale = response.headers.has(DEVICE_HEADER);
    if (stale) retryLater();
    return { keys, stale };
  } catch (error) {
    retryLater();
    throw error;
  }
}

export function resetAirspacePresence(): void {
  if (forget === undefined) return;
  clearTimeout(forget);
  forget = undefined;
  presence = null;
}

/** The map may draw an older release while warning of missing coverage. Exact offline hits are current. */
export async function mapAirspaceTile(x: number, y: number, signal?: AbortSignal) {
  if (!AIRSPACE_TAG) return { data: null, stale: true };
  const { keys, stale } = await (presence ??= readPresence());
  if (!keys.has(tileKey(x, y))) return { data: null, stale };
  const response = await fetch(`/airspace/${AIRSPACE_TAG}/${TILE_ZOOM}/${x}/${y}.pbf`, { signal });
  if (!response.ok) throw new Error(`airspace tile ${response.status}`);
  return { data: await response.arrayBuffer(), stale: stale || response.headers.has(DEVICE_HEADER) };
}

/** Only a current tile may enter the Windgram and route caches. A rejection leaves the affected area unknown. */
export async function airspaceTile(x: number, y: number): Promise<ArrayBuffer | null> {
  const { data, stale } = await mapAirspaceTile(x, y);
  if (stale) throw new Error('Current airspace unavailable');
  return data;
}
