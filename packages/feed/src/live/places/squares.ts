/** The launches of the catalogue, square by square, as the site ships them. */
import { SITE_SQUARES } from '@av/client/site-squares';
import { SITE_TILES } from '@av/client/site-version';
import { eachRow, validSection, type SiteIndex } from '@av/client/sites';
import { WORLD, xy, type Box, type Fit, type Listed, type Pos } from '@av/pilot';
import { LOADING, ready, type Reading } from '../../reading.ts';
import type { Asks } from '../asks.ts';

/** Launch files cover the world in this many squares each way. */
const SQUARES = 64;
const SIDE = WORLD / SQUARES;
/** A view over more squares than this is too wide for marks. */
const MOST = 9;
const KEPT = 24;
/** Bit by bit, whether a square has launches at all. */
const isFilled = (key: number): boolean => (SITE_SQUARES[key >> 5]! & (1 << (key & 31))) !== 0;

export interface Row extends Listed {
  readonly at: Pos;
}
type Section = NonNullable<SiteIndex['pge']>;
export const idOf = (lat: number, lon: number): string => `${lat.toFixed(5)},${lon.toFixed(5)}`;
/** Two bits for each of eight winds. */
const sectorsOf = (wind: number): readonly Fit[] =>
  Array.from({ length: 8 }, (_, i) => Math.min(2, (wind >> (i * 2)) & 3) as Fit);
/** A closed launch has no winds in the files. Those from before `shut` do not say which of the launches without winds are closed. */
function isShut({ shut, wind }: Section, i: number): boolean | null {
  if (shut) return shut.includes(i);
  return wind?.[i] ? false : null;
}
function rowsOf(section: Section): Row[] {
  const rows: Row[] = [];
  eachRow(section, (i, lat, lon) => {
    const wind = section.wind?.[i] ?? 0;
    const page = section.ref?.[i];
    rows.push({
      id: idOf(lat, lon),
      name: section.name[i]!.trim() || 'Launch',
      area: '',
      lat,
      lon,
      at: xy(lat, lon),
      kind: 'launch',
      closed: isShut(section, i),
      ...(wind ? { sectors: sectorsOf(wind), guessed: section.est?.[i] === 1 } : {}),
      ...(page ? { page: `https://www.paraglidingearth.com/?site=${page}` } : {})
    });
  });
  return rows;
}

/** Reads one of the launch files; null when the site has none of that name. */
export type LoadSites = <T>(file: string, signal: AbortSignal) => Promise<T | null>;
export const sitesFrom =
  (base: string, fetchImpl: typeof fetch): LoadSites =>
  async <T>(file: string, signal: AbortSignal): Promise<T | null> => {
    const answer = await fetchImpl(`${base}/sites/${SITE_TILES.version}/${file}.json`, { signal });
    /* the pages of the site answer a missing file with their own start page */
    if (answer.status === 404 || !answer.headers.get('content-type')?.includes('json')) return null;
    if (!answer.ok) throw new Error(`launches ${answer.status}`);
    return (await answer.json()) as T;
  };

/** Squares under a view, or null when there are too many. A view may reach over the date line. */
function keysUnder([x0, y0, x1, y1]: Box): number[] | null {
  const [from, to] = [Math.floor(x0 / SIDE), Math.floor(x1 / SIDE)];
  const [top, low] = [Math.max(0, Math.floor(y0 / SIDE)), Math.min(SQUARES - 1, Math.floor(y1 / SIDE))];
  if ((to - from + 1) * (low - top + 1) > MOST) return null;
  const keys: number[] = [];
  for (let x = from; x <= to; x++)
    for (let y = top; y <= low; y++) keys.push((((x % SQUARES) + SQUARES) % SQUARES) * SQUARES + y);
  return keys;
}
const NONE = ready<readonly Row[]>([]);
export function createSquares(asks: Asks, load: LoadSites) {
  const square = (key: number): Reading<readonly Row[]> => {
    if (!isFilled(key)) return NONE;
    return asks.ask(
      'square',
      String(key),
      async signal => {
        const file = await load<Pick<SiteIndex, 'pge' | 'osm'>>(String(key), signal);
        return [file?.pge, file?.osm].flatMap(section => (validSection(section) ? rowsOf(section) : []));
      },
      { most: KEPT }
    );
  };
  /** Launches in a view. What is there shows while the rest loads. */
  return (view: Box): Reading<readonly Row[]> => {
    const [x0, y0, x1, y1] = view;
    const answers = keysUnder(view)?.map(square);
    if (!answers) return NONE;
    const rows = answers.flatMap(answer =>
      answer.state === 'ready' ? answer.value.filter(({ at: [x, y] }) => x >= x0 && x <= x1 && y >= y0 && y <= y1) : []
    );
    if (rows.length) return ready(rows);
    if (answers.some(({ state }) => state === 'loading')) return LOADING;
    return (answers.find(({ state }) => state === 'blank') as Reading<never> | undefined) ?? NONE;
  };
}
