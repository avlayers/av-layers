/** Satellite pictures. The tile server (apps/tiles) announces their size and lists the providers by area. */
import type { Photo } from '@av/map';
import { latLon, zoomOf } from '@av/pilot';
import { MINUTE_MS } from '@av/air/math';
import { isInvented, render, S, viewBox } from '@av/state';
import { land, landNames, type LandName } from '@av/tokens';
import { creditsIn, type PhotoCredit, type Source } from './credits.ts';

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
/** The map styles to choose from. Satellite pictures need a tile server; the sample map has painted ones. */
export const mapStyles = (): readonly LandName[] =>
  TILES === undefined && !isInvented() ? landNames.filter(id => !land[id].photo) : landNames;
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
  if (!land[S.theme].photo || TILES === undefined) return null;
  void ask();
  return pictures;
}
export const photoNow = (): Photo | null => picturesNow()?.photo ?? null;
/** The pictures whatever the map style, for the 3D view: null until the server answers. */
export function photoTiles(): Photo | null {
  if (TILES === undefined) return null;
  void ask();
  return pictures?.photo ?? null;
}

/** Credits of the pictures in view; `anyStyle` for the 3D view, which drapes them whatever the map style. */
export function photoCredits(anyStyle = false): readonly PhotoCredit[] {
  const now = anyStyle && TILES !== undefined ? pictures : picturesNow();
  if (!now) return [];
  const [x0, y0, x1, y1] = viewBox();
  const [southWest, northEast] = [latLon([x0, y1]), latLon([x1, y0])];
  const area = [southWest.lon, southWest.lat, northEast.lon, northEast.lat] as const;
  return creditsIn(now.sources, area, Math.min(zoomOf(S.map.k), now.photo.deepest));
}
