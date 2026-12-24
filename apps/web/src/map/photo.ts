/** Pictures from the air under the forecast, and whose they are. The tile server (apps/tiles) says who took what, for which part of the world. */
import { latLon } from '@av/pilot';
import { zoomOf } from '@av/map';
import { render } from '../core/run.ts';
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
const TEMPLATE = String(import.meta.env.VITE_SATELLITE_TILES ?? '');
const META = TEMPLATE.split('/v1/satellite/');
/** Until the server has said better: what most providers serve. */
const SIZE = 256;
const DEEPEST = 19;
export const photoTiles = TEMPLATE
  ? { tiles: TEMPLATE.replaceAll('{mode}', 'base'), size: SIZE, deepest: DEEPEST }
  : null;

let sources: readonly Source[] | null = null;
let asked = false;
/** Credits come as markup; only their words are shown. @internal */
export const wordsOf = (markup: string): string =>
  markup
    .replace(/<[^>]*>/g, '')
    .replaceAll('&copy;', '©')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim();
/** @internal */
export function creditsIn(list: readonly Source[], [west, south, east, north]: Box, zoom: number): readonly string[] {
  const here = list.filter(
    ({ minZoom = 0, maxZoom = 24, bounds, seasons }) =>
      Math.min(zoom, DEEPEST) >= minZoom &&
      Math.min(zoom, maxZoom) <= maxZoom &&
      (!seasons || seasons.includes('base')) &&
      (!bounds || bounds.some(([w, s, e, n]) => w < east && e > west && s < north && n > south))
  );
  return [...new Set(here.map(({ attribution }) => wordsOf(attribution)).filter(Boolean))];
}
/** Who took the pictures in view. */
export function photoCredits(): readonly string[] {
  if (S.theme !== 'sat' || !photoTiles) return [];
  if (!asked && META.length > 1) {
    asked = true;
    void fetch(`${META[0]}/v1/satellite/meta`)
      .then(answer =>
        answer.ok
          ? (answer.json() as Promise<{ readonly sources?: readonly Source[]; readonly attribution?: string }>)
          : null
      )
      .then(
        meta => {
          sources = meta ? (meta.sources?.length ? meta.sources : [{ attribution: meta.attribution ?? '' }]) : null;
          asked = meta !== null;
          render();
        },
        () => {
          asked = false;
        }
      );
  }
  const [x0, y0, x1, y1] = viewBox();
  const a = latLon([x0, y1]);
  const b = latLon([x1, y0]);
  return sources ? creditsIn(sources, [a.lon, a.lat, b.lon, b.lat], zoomOf(S.map.k)) : [];
}
