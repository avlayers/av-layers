/** The listed launches, from the files of the site, one per square. */
import { SITE_SQUARES } from '@av/client/site-squares';
import { SITE_TILES } from '@av/client/site-version';
import { eachRow, validSection, type SiteIndex } from '@av/client/sites';
import { placeId, WORLD, xy, type Box, type Listed, type Pos } from '@av/pilot';
import type { Fit } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { lackOf, ready, worstLack, type Reading } from '../../reading.ts';
import type { RequestCache } from '../requests.ts';

/** Number of squares in each direction. */
const SQUARES = 64;
const SIDE = WORLD / SQUARES;
/** Greatest number of squares of a view. */
const MAX = 9;
const KEPT = 24;
/** One bit per square: whether it has launches. */
const isFilled = (key: number): boolean => (SITE_SQUARES[key >> 5]! & (1 << (key & 31))) !== 0;

export interface Row extends Listed {
  readonly at: Pos;
}
type Section = NonNullable<SiteIndex['pge']>;
/** Two bits for each of the eight wind directions. */
const sectorsOf = (wind: number): readonly Fit[] =>
  Array.from({ length: 8 }, (_, i) => Math.min(2, (wind >> (i * 2)) & 3) as Fit);
/** Closed launches have no wind directions. Files without the `shut` flag do not tell which launches without directions are closed. */
function isShut({ shut, wind }: Section, i: number): boolean | null {
  if (shut) return shut.includes(i);
  return wind?.[i] ? false : null;
}
function rowsOf(section: Section): Row[] {
  const rows: Row[] = [];
  eachRow(section, (i, lat, lon) => {
    const wind = section.wind?.[i] ?? 0;
    const alt = section.alt?.[i];
    const page = section.ref?.[i];
    rows.push({
      id: placeId({ lat, lon }),
      name: section.name[i]!.trim() || 'Launch',
      area: '',
      lat,
      lon,
      at: xy(lat, lon),
      kind: 'launch',
      closed: isShut(section, i),
      ...(alt ? { alt } : {}),
      ...(wind ? { sectors: sectorsOf(wind), guessed: section.est?.[i] === 1 } : {}),
      ...(page ? { page: `https://www.paraglidingearth.com/?site=${page}` } : {})
    });
  });
  return rows;
}

/** Reads one of the launch files. */
export type LoadSites = <T>(file: string, signal: AbortSignal) => Promise<T>;
export const sitesFrom =
  (base: string, fetchImpl: typeof fetch): LoadSites =>
  async <T>(file: string, signal: AbortSignal): Promise<T> => {
    const answer = await fetchImpl(`${base}/sites/${SITE_TILES.version}/${file}.json`, { signal });
    /* only existing files are requested, so a text page comes from a captive portal or from a site without the files */
    const isFile = answer.ok && answer.headers.get('content-type')?.includes('json');
    if (!isFile) throw new Error(`launches ${answer.status}`);
    return (await answer.json()) as T;
  };

/** Squares of a view; null if there are too many. A view can cross the date line. */
function keysUnder([x0, y0, x1, y1]: Box): number[] | null {
  const [from, to] = [Math.floor(x0 / SIDE), Math.floor(x1 / SIDE)];
  const [top, low] = [Math.max(0, Math.floor(y0 / SIDE)), Math.min(SQUARES - 1, Math.floor(y1 / SIDE))];
  if ((to - from + 1) * (low - top + 1) > MAX) return null;
  const keys: number[] = [];
  for (let x = from; x <= to; x++)
    for (let y = top; y <= low; y++) keys.push((((x % SQUARES) + SQUARES) % SQUARES) * SQUARES + y);
  return keys;
}
const NONE = ready<readonly Row[]>([]);
export function createSquares(requests: RequestCache, load: LoadSites) {
  const square = (key: number): Reading<readonly Row[]> => {
    if (!isFilled(key)) return NONE;
    return requests.read(
      'square',
      String(key),
      async signal => {
        const { pge, osm } = await load<Pick<SiteIndex, 'pge' | 'osm'>>(String(key), signal);
        return [pge, osm].flatMap(section => (validSection(section) ? rowsOf(section) : []));
      },
      { max: KEPT }
    );
  };
  const inside = (answers: readonly Reading<readonly Row[]>[], [x0, y0, x1, y1]: Box): Reading<readonly Row[]> => {
    const rows = answers.flatMap(answer =>
      answer.state === 'ready' ? answer.value.filter(({ at: [x, y] }) => x >= x0 && x <= x1 && y >= y0 && y <= y1) : []
    );
    const lack = worstLack(answers.map(lackOf));
    return lack && !rows.length ? lack : ready(rows, lack);
  };
  /* a draw reads the same view several times */
  const views = new Cache<string, Reading<readonly Row[]>>(8);
  /** The loaded launches in a view: the same list until more are loaded. */
  return (view: Box): Reading<readonly Row[]> => {
    const answers = keysUnder(view)?.map(square);
    return answers ? views.of(view.join(), () => inside(answers, view), answers) : NONE;
  };
}
