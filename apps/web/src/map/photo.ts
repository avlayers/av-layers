/** Pictures from the air under the forecast, and whose they are. The tile server (apps/tiles) says who took what, for which part of the world. */
import { zoomOf } from '@av/map';
import { latLon } from '@av/pilot';
import { render } from '../core/frames.ts';
import { S } from '../core/state.ts';
import { viewBox } from '../core/world.ts';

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
/** Until the server has said better: what most providers serve. */
const SIZE = 256;
const DEEPEST = 19;
export const photoTiles = TEMPLATE
  ? { tiles: TEMPLATE.replaceAll('{mode}', 'base'), size: SIZE, deepest: DEEPEST }
  : null;

/** Credits come as markup; only their words are shown. @internal */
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
/** Not asked again before this moment, epoch ms: never once it has answered. */
let nextAt = 0;
const AGAIN_MS = 60_000;
const sourcesOf = ({ sources: all = [], attribution = '' }: Meta): readonly Source[] =>
  all.length ? all : [{ attribution }];
/** Asks the tile server once, and a minute later if it did not answer. */
async function askSources(): Promise<void> {
  if (TILES === undefined || Date.now() < nextAt) return;
  nextAt = Infinity;
  try {
    const answer = await fetch(`${HOST}/v1/satellite/meta`);
    if (!answer.ok) throw new Error(`${answer.status}`);
    sources = sourcesOf((await answer.json()) as Meta);
    render();
  } catch {
    nextAt = Date.now() + AGAIN_MS;
  }
}
/** Who took the pictures in view. */
export function photoCredits(): readonly string[] {
  if (S.theme !== 'sat' || !photoTiles) return [];
  void askSources();
  if (!sources) return [];
  const [x0, y0, x1, y1] = viewBox();
  const [southWest, northEast] = [latLon([x0, y1]), latLon([x1, y0])];
  return creditsIn(sources, [southWest.lon, southWest.lat, northEast.lon, northEast.lat], zoomOf(S.map.k));
}
