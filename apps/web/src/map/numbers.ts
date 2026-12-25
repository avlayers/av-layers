/** Numbers out of whatever colours the map, or out of the wind: samples on a grid, and the highest and lowest in view. */
import type { Field } from '@av/feed';
import { edges, peaks, spread, writeNumber, writePeak, type Rect, type Room, type Stage, type Value } from '@av/map';
import { clamp, polar, RAD } from '@av/sky/math';
import { S } from '../core/state.ts';
import { U } from '../core/world.ts';
import { heightKey, stamp, valueReader, windNow } from './fields.ts';
import { FONT } from './font.ts';
import { LAYERS, shownLayer } from './layers.ts';
import { GAP } from './windmarks.ts';

interface Metric {
  readonly key: string;
  readonly at: Field['at'];
  readonly say: (value: number) => string;
  /** Values below this are not worth a number. */
  readonly least: number;
  /** The lowest places tell something too. */
  readonly hasLows: boolean;
}
function metricNow(): Metric | null {
  const layer = shownLayer();
  if (!layer) {
    const at = S.map.wind ? valueReader('speed') : null;
    return at && { key: 'wind', at, say: value => U().wind(value), least: -1, hasLows: true };
  }
  const { scale, say, step, below, tone, lows } = LAYERS[layer];
  const at = valueReader(layer);
  const least = below || tone ? -Infinity : scale().steps[0]! * 0.5;
  return at && { key: layer, at, say: say ?? step, least, hasLows: lows };
}

/** Half the width of a number, px. */
const halfOf = (words: string): number => words.length * 3.8 + 2;
export function drawNumbers(stage: Stage, c: CanvasRenderingContext2D, isDark: boolean, room: Room): void {
  const metric = S.map.numbers ? metricNow() : null;
  if (!metric) return;
  const wind = !shownLayer() && S.map.marks ? windNow() : null;
  const { w } = stage.size;
  spread(stage.bounds(10), 1 / stage.view.k, GAP, (x, y) => {
    const value = metric.at(x, y);
    if (value === null || !Number.isFinite(value) || value < metric.least) return;
    const words = metric.say(value);
    const half = halfOf(words);
    const [dx, dy] = behind(wind?.(x, y) ?? null, half);
    const [px, py] = stage.at(x, y);
    const [left, base] = [px + dx, py + 4 + dy];
    const isIn = left >= half + 4 && left <= w - half - 4 && base >= 14;
    if (isIn && room.claim([left - half, base - 10, left + half, base + 3]))
      writeNumber(c, words, left, base, isDark, FONT);
  });
}
/** A number stands behind the mark of the wind, never on its feathers. */
function behind(blow: readonly [number, number] | null, half: number): readonly [dx: number, dy: number] {
  if (!blow) return [0, 0];
  const from = polar(...blow).from * RAD;
  return [-Math.sin(from) * (half + 5), 0.5 + Math.cos(from) * 13];
}

/* ---- highest and lowest in view: worked out when the map rests, so they do not flicker under a finger ---- */
/** Pixels between two samples, and between two tags; how many tags of each kind. */
const EVERY = 13;
const APART = 105;
const HIGHS = 3;
const LOWS = 2;
const TAG_H = 25;
let found: { readonly key: string; readonly highs: readonly Value[]; readonly lows: readonly Value[] } = {
  key: '',
  highs: [],
  lows: []
};
/** Samples of what can be seen between the buttons. */
function samplesOf(stage: Stage, { at }: Metric, room: Room): readonly Value[] {
  const [right, floor] = edges(stage.size);
  const samples: Value[] = [];
  for (let py = 42; py < floor - 14; py += EVERY)
    for (let px = 16; px < right - 14; px += EVERY) {
      const [x, y] = stage.back(px, py);
      const v = room.open([px, py, px + 1, py + 1]) ? at(x, y) : null;
      if (v !== null) samples.push({ x, y, v });
    }
  return samples;
}
function findPeaks(stage: Stage, metric: Metric, room: Room): void {
  const { view, size } = stage;
  const place = [view.x.toFixed(0), view.y.toFixed(0), view.k.toFixed(2), ...edges(size)];
  const key = [metric.key, S.t, heightKey(), stamp(), ...place].join();
  if (key === found.key || stage.busy || S.scrub) return;
  const samples = samplesOf(stage, metric, room);
  const apart = APART / view.k;
  found = {
    key,
    highs: peaks(samples, true, apart, HIGHS, metric.least),
    lows: metric.hasLows ? peaks(samples, false, apart, LOWS) : []
  };
}
/** Over its point, under it, or beside it, wherever nothing is in the way. */
function placeTag(stage: Stage, [x, y]: readonly [number, number], wide: number, room: Room): Rect | null {
  const [right, floor] = edges(stage.size);
  if (x < 0 || x > right || y < 0 || y > floor) return null;
  const corners = [
    [x - wide / 2, y - 32],
    [x - wide / 2, y + 10],
    [x + 9, y - 11.5],
    [x - wide - 9, y - 11.5]
  ] as const;
  const boxes = corners.map(([a, top]): Rect => {
    const left = clamp(a, 4, right - wide - 4);
    return [left - 2, top - 2, left + wide + 2, top + TAG_H];
  });
  return boxes.find(box => box[1] > 6 && box[3] < floor && room.claim(box)) ?? null;
}
export function drawPeaks(stage: Stage, c: CanvasRenderingContext2D, room: Room): void {
  const metric = S.map.peaks ? metricNow() : null;
  if (!metric) return;
  findPeaks(stage, metric, room);
  const write = ({ x, y, v }: Value, isHigh: boolean): void => {
    const at = stage.at(x, y);
    const words = metric.say(v);
    const wide = words.length * 8.2 + 25;
    const box = placeTag(stage, at, wide, room);
    if (box) writePeak(c, words, at, [box[0] + 2, box[1] + 2], wide, isHigh, FONT);
  };
  for (const high of found.highs) write(high, true);
  for (const low of found.lows) write(low, false);
}
