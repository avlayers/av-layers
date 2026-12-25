/** Satellite pictures and their credits. The tile server (apps/tiles) lists the providers by area. */
import { MINUTE_MS } from '@av/sky/math';
import { zoomOf } from '@av/map';
import { latLon } from '@av/pilot';
import { render } from '../core/frames.ts';
import { S } from '../core/state.ts';
import { viewBox } from '../core/view.ts';

type Box = readonly [west: number, south: number, east: number, north: number];
interface Source {
  readonly attribution: string;
  readonly minZoom?: number;
  readonly maxZoom?: number;
  readonly bounds?: readonly Box[];
  readonly seasons?: readonly string[];
}
interface Meta {
  readonly sources?: readonly Source[];
  readonly attribution?: string;
}
const TEMPLATE = String(import.meta.env.VITE_SATELLITE_TILES ?? '');
const [HOST = '', TILES] = TEMPLATE.split('/v1/satellite/');
/** Defaults until the server has answered. */
const SIZE = 256;
const DEEPEST = 19;
export const photoTiles = TEMPLATE
  ? { tiles: TEMPLATE.replaceAll('{mode}', 'base'), size: SIZE, deepest: DEEPEST }
  : null;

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
  const level = Math.min(zoom, DEEPEST);
  const isHere = ({ minZoom = 0, bounds, seasons }: Source): boolean =>
    level >= minZoom && (seasons?.includes('base') ?? true) && (bounds?.some(box => overlaps(view, box)) ?? true);
  const words = sources.filter(isHere).map(({ attribution }) => wordsOf(attribution));
  return [...new Set(words.filter(Boolean))];
}

let sources: readonly Source[] | null = null;
/** Time of the next request, epoch ms. Never after an answer. */
let nextAt = 0;
const AGAIN_MS = MINUTE_MS;
const sourcesOf = ({ sources: all = [], attribution = '' }: Meta): readonly Source[] =>
  all.length ? all : [{ attribution }];
/** Requests the metadata once, and again after a minute if that failed. */
async function askSources(): Promise<void> {
  if (TILES === undefined || Date.now() < nextAt) return;
  nextAt = Infinity;
  try {
    const response = await fetch(`${HOST}/v1/satellite/meta`);
    if (!response.ok) throw new Error(`${response.status}`);
    sources = sourcesOf((await response.json()) as Meta);
    render();
  } catch {
    nextAt = Date.now() + AGAIN_MS;
  }
}
/** Credits of the pictures in view. */
export function photoCredits(): readonly string[] {
  if (S.theme !== 'sat' || !photoTiles) return [];
  void askSources();
  if (!sources) return [];
  const [x0, y0, x1, y1] = viewBox();
  const [southWest, northEast] = [latLon([x0, y1]), latLon([x1, y0])];
  return creditsIn(sources, [southWest.lon, southWest.lat, northEast.lon, northEast.lat], zoomOf(S.map.k));
}
