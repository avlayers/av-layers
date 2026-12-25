/** Satellite pictures and their credits. The tile server (apps/tiles) announces their size and lists the providers by area. */
import type { Photo } from '@av/map';
import { zoomOf } from '@av/map';
import { latLon } from '@av/pilot';
import { MINUTE_MS } from '@av/sky/math';
import { render } from '../core/frames.ts';
import { S } from '../core/state.ts';
import { viewBox } from '../core/view.ts';

type Box = readonly [west: number, south: number, east: number, north: number];
interface Source {
  readonly attribution: string;
  readonly minZoom?: number;
  readonly bounds?: readonly Box[];
  readonly seasons?: readonly string[];
}
interface Meta {
  readonly tileSize?: number;
  readonly maxZoom?: number;
  readonly sources?: readonly Source[];
  readonly attribution?: string;
}
interface Pictures {
  readonly photo: Photo;
  readonly sources: readonly Source[];
}
const TEMPLATE = String(import.meta.env.VITE_SATELLITE_TILES ?? '');
const [HOST = '', TILES] = TEMPLATE.split('/v1/satellite/');
const DEEPEST = 19;
const picturesOf = ({ tileSize, maxZoom = DEEPEST, sources = [], attribution = '' }: Meta): Pictures => ({
  photo: { tiles: TEMPLATE.replaceAll('{mode}', 'base'), size: tileSize === 512 ? 512 : 256, deepest: maxZoom },
  sources: sources.length ? sources : [{ attribution }]
});

/** Null until the server has answered or failed, so no picture loads in the wrong size or without its credit. */
let pictures: Pictures | null = null;
/** Time of the next request, epoch ms. Never after an answer. */
let nextAt = 0;
/** Asks the server once, and again after a minute if that failed. */
async function ask(): Promise<void> {
  if (Date.now() < nextAt) return;
  nextAt = Infinity;
  try {
    const response = await fetch(`${HOST}/v1/satellite/meta`);
    if (!response.ok) throw new Error(`${response.status}`);
    pictures = picturesOf((await response.json()) as Meta);
  } catch {
    nextAt = Date.now() + MINUTE_MS;
    pictures ??= picturesOf({ attribution: 'Satellite imagery' });
  }
  render();
}
/** The pictures while they are on the map. */
function picturesNow(): Pictures | null {
  if (S.theme !== 'sat' || TILES === undefined) return null;
  void ask();
  return pictures;
}
export const photoNow = (): Photo | null => picturesNow()?.photo ?? null;

/** Credits are HTML; only their text is shown. @internal */
export const wordsOf = (markup: string): string =>
  markup
    .replace(/<[^>]*>/g, '')
    .replaceAll('&copy;', '©')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim();
const overlaps = ([west, south, east, north]: Box, [w, s, e, n]: Box): boolean =>
  w < east && e > west && s < north && n > south;
/** @internal */
export function creditsIn(sources: readonly Source[], view: Box, zoom: number): readonly string[] {
  const isHere = ({ minZoom = 0, bounds, seasons }: Source): boolean =>
    zoom >= minZoom && (seasons?.includes('base') ?? true) && (bounds?.some(box => overlaps(view, box)) ?? true);
  const words = sources.filter(isHere).map(({ attribution }) => wordsOf(attribution));
  return [...new Set(words.filter(Boolean))];
}
/** Credits of the pictures in view. */
export function photoCredits(): readonly string[] {
  const now = picturesNow();
  if (!now) return [];
  const [x0, y0, x1, y1] = viewBox();
  const [southWest, northEast] = [latLon([x0, y1]), latLon([x1, y0])];
  const view: Box = [southWest.lon, southWest.lat, northEast.lon, northEast.lat];
  return creditsIn(now.sources, view, Math.min(zoomOf(S.map.k), now.photo.deepest));
}
