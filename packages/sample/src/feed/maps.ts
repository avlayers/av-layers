/** Fields, winds and lines over the region. */
import {
  blank,
  choiceKey,
  lackOf,
  mapReading,
  ready,
  RIDGE,
  SURFACE_M,
  unserved,
  type Choice,
  type Field,
  type FieldId,
  type LineId,
  type Lines,
  type MapItem,
  type Reading,
  type WindField,
  type WindHeight
} from '@av/feed';
import { latLon, windFromColumns, xy, type AreaWind, type Pos } from '@av/pilot';
import { rises } from '@av/air';
import { Cache } from '@av/air/cache';
import { KMH, mix4 } from '@av/air/math';
import { ORIGIN } from '../ground.ts';
import { sampleWinds } from '../hours.ts';
import { dayOf, pressureAt, type Version } from '../weather/days.ts';
import type { Weather } from '../weather/index.ts';
import { HEIGHT, WIDTH } from '../weather/terrain.ts';
import { isInside, local, type Outside } from './outside.ts';
import { LAST_MAP, modelOn, versionOf, type Runs } from './runs.ts';
import { HEIGHTS, MIN_HEIGHT, SLOPES, STRONGEST, VALUES } from './values.ts';
import { slotOf } from './weeks.ts';

/** Side of a cell, units: smaller for layers that depend on slopes. */
const FINE = 8;
const COARSE = 16;
/** Greatest number of cached fields, and of answers of every other kind. */
const MAX_FIELDS = 60;
const MAX = 20;
/** Number of cells per row in their keys. */
const ROW = 4096;
type Place<T> = (x: number, y: number) => T | null;

/** Bilinear interpolation between the centres of four cells; at the edge the value of the cell. */
const smoothed =
  (at: Place<number>, size: number): Place<number> =>
  (x, y) => {
    const [u, v] = local([x, y]).map(d => d / size - 0.5) as [number, number];
    const i = Math.floor(u);
    const j = Math.floor(v);
    const read = (m: number, n: number) => at(ORIGIN[0] + (m + 0.5) * size, ORIGIN[1] + (n + 0.5) * size);
    const [a, b, c, d] = [read(i, j), read(i + 1, j), read(i, j + 1), read(i + 1, j + 1)];
    if (a === null || b === null || c === null || d === null) return at(x, y);
    return mix4(a, b, c, d, u - i, v - j);
  };
/** Height of the requested wind, m above the sea. */
function heightOf(weather: Weather, height: WindHeight, x: number, y: number, t: number): number {
  if (height.kind === 'sea') return height.metres;
  if (height.kind === 'top' && rises(weather.climb(x, y, t))) return weather.top(x, y, t) - 100;
  return weather.ground(x, y) + (height.kind === 'ground' ? height.metres : SURFACE_M);
}

/** Values on a grid of cells, calculated when they are read. */
function gridded<T>(size: number, value: (x: number, y: number) => T): Place<T> {
  const cells = new Map<number, T>();
  return (x, y) => {
    const [i, j] = local([x, y]).map(d => Math.floor(d / size)) as [number, number];
    if (i < 0 || j < 0 || i * size >= WIDTH || j * size >= HEIGHT) return null;
    const at = j * ROW + i;
    const cached = cells.get(at);
    if (cached !== undefined) return cached;
    const made = value((i + 0.5) * size, (j + 0.5) * size);
    cells.set(at, made);
    return made;
  };
}
function windAt(height: WindHeight, from: Weather, t: number): WindField['at'] {
  return gridded(FINE, (x, y) => {
    const z = heightOf(from, height, x, y, t);
    if (z < from.ground(x, y) - 30) return null;
    const [east, south] = from.wind(x, y, z, t);
    return [east / KMH, -south / KMH] as const;
  });
}
function windOf(height: WindHeight, from: Weather, t: number): Omit<WindField, 'from'> {
  const at = windAt(height, from, t);
  if (height.kind !== 'top') return { at };
  const hasLift = gridded(FINE, (x, y) => rises(from.climb(x, y, t)));
  return { at, isAtSurface: (x, y) => hasLift(x, y) === false };
}
function fieldAt(id: FieldId, from: Weather, t: number): Place<number> {
  const size = SLOPES.has(id) ? FINE : COARSE;
  const cells = gridded(size, (x, y) => VALUES[id](from, x, y, t));
  return smoothed(cells, size);
}
function fieldOf(id: FieldId, from: Weather, t: number): Omit<Field, 'from'> {
  const at = fieldAt(id, from, t);
  if (id === 'ridge') {
    // Use the wind and gust at the map point. Smoothing after the cutoff leaks lift from adjacent cells.
    const wind = windAt({ kind: 'ground', metres: RIDGE.above }, from, t);
    const gust = fieldAt('gust', from, t);
    return {
      at(x, y) {
        const flow = wind(x, y);
        if (!flow) return null;
        if (Math.hypot(...flow) >= RIDGE.windLimitMps) return 0;
        const peak = gust(x, y);
        if (peak === null) return null;
        return peak >= RIDGE.gustLimitMps ? 0 : at(x, y);
      }
    };
  }
  if (!HEIGHTS.has(id)) return { at, strongest: STRONGEST[id] };
  return {
    at(x, y) {
      const height = at(x, y);
      return height === null || height < MIN_HEIGHT ? null : height;
    }
  };
}

export function createMaps(outside: Outside, runs: Runs, weather: (version: Version) => Weather) {
  /** The weather of an hour. */
  const at = (t: number, choice: Choice): Reading<Weather> => {
    const day = dayOf(t);
    const id = modelOn(day, choice);
    return outside.shut() ?? (id ? ready(weather(versionOf(id, day, choice))) : blank('outside'));
  };
  /** The same for map layers. Those of the servers end before the forecasts of launches. */
  const over = (t: number, choice: Choice): Reading<Weather> => {
    const own = at(t, choice);
    const isOver = outside.gaps && dayOf(t) > LAST_MAP;
    return isOver && own.state === 'ready' ? unserved('map-days') : own;
  };
  /** Answers by layer, hour and run. Every one is the same object until the next change of the weather. */
  const fields = new Cache<string, Field>(MAX_FIELDS);
  const winds = new Cache<string, WindField>(MAX);
  const areas = new Cache<string, AreaWind>(MAX);
  const lines = new Cache<string, Lines>(MAX);
  const keyOf = (name: string, t: number, choice: Choice) => [name, t, choiceKey(choice)].join('|');

  return {
    at,
    over,
    field(id: FieldId, t: number, choice: Choice): Reading<Field> {
      const isSubstitute = outside.gaps && id === 'sight' && modelOn(dayOf(t), choice) === 'icon-eu';
      if (isSubstitute && choice.model) return unserved('layer');
      const own: Choice = isSubstitute ? { model: 'gfs' } : choice;
      const slot = slotOf(t);
      const key = keyOf(isSubstitute ? `${id} of another model` : id, slot, own);
      return mapReading(over(t, own), from =>
        fields.of(key, () => ({ ...fieldOf(id, from, slot), from: runs.on(dayOf(t), own)! }))
      );
    },
    wind(height: WindHeight, t: number, choice: Choice): Reading<WindField> {
      const slot = slotOf(t);
      const key = keyOf(`${height.kind} ${'metres' in height ? height.metres : ''}`, slot, choice);
      return mapReading(over(t, choice), from =>
        winds.of(key, () => ({
          ...windOf(height, from, slot),
          from: runs.on(dayOf(t), choice)!
        }))
      );
    },
    winds(t: number, choice: Choice): Reading<AreaWind> {
      const slot = slotOf(t);
      return mapReading(over(t, choice), from =>
        areas.of(keyOf('', slot, choice), () =>
          windFromColumns(place => {
            const [x, y] = local(place);
            return isInside(latLon(place)) ? sampleWinds(from, { x, y, t: slot }) : null;
          })
        )
      );
    },
    lines(id: LineId, t: number, choice: Choice): Reading<Lines> {
      if (outside.gaps && id === 'meeting' && modelOn(dayOf(t), choice) === 'gfs') return unserved('meeting');
      return mapReading(over(t, choice), () => lines.of(keyOf(id, t, choice), () => ({ lines: LINES[id](t) })));
    },
    lack(what: Exclude<MapItem, 'airspace'>, t: number, choice: Choice): Reading<never> | null {
      const day = dayOf(t);
      const model = modelOn(day, choice);
      if (outside.gaps && what === 'sight' && model === 'icon-eu') {
        if (choice.model) return unserved('layer');
        return lackOf(over(t, { model: 'gfs' }));
      }
      if (outside.gaps && what === 'meeting' && model === 'gfs') return unserved('meeting');
      return lackOf(over(t, choice));
    }
  };
}
export type Maps = ReturnType<typeof createMaps>;

/** The convergence lines, the first one strong. */
const MEETING: Lines['lines'] = (
  [
    [
      [47.36, 11.3],
      [47.375, 11.42],
      [47.385, 11.55],
      [47.4, 11.66],
      [47.425, 11.78],
      [47.445, 11.86]
    ],
    [
      [47.62, 11.2],
      [47.615, 11.4],
      [47.6, 11.58],
      [47.61, 11.75],
      [47.6, 11.94]
    ],
    [
      [47.15, 11.55],
      [47.18, 11.68],
      [47.2, 11.76]
    ]
  ] as const
).map((line, i) => ({ value: i ? 0 : 1, points: line.map(([lat, lon]) => xy(lat, lon)) }));
/** Three isobars, 2 hPa apart, across the region. */
function isobars(middle: number): Lines['lines'] {
  return [-2, 0, 2].map(step => ({
    value: Math.round(middle) + step,
    points: Array.from({ length: 12 }, (_, i): Pos => [
      ORIGIN[0] + (i / 11) * WIDTH,
      ORIGIN[1] + 760 + step * 230 + 60 * Math.sin(i / 2.4 + step)
    ])
  }));
}
const LINES: Readonly<Record<LineId, (t: number) => Lines['lines']>> = {
  meeting: () => MEETING,
  pressure: t => isobars(pressureAt(t))
};
