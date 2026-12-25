/** Values of the coloured layer, or of the wind, as numbers: on a grid, and the highest and lowest in view. */
import type { Field } from '@av/feed';
import { edges, peaks, spread, writeOn, writePeak, type Rect, type Room, type Stage, type Value } from '@av/map';
import { clamp, polar, RAD } from '@av/sky/math';
import type { MapStyle } from '@av/tokens';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { dataKey, heightKey, valueReader, windNow } from './fields.ts';
import { LAYERS, shownLayer } from './layers.ts';
import { GAP } from './windmarks.ts';

interface Metric {
  readonly key: string;
  readonly at: Field['at'];
  readonly format: (value: number) => string;
  /** Lower values get no number. */
  readonly min: number;
  /** Also tag the lowest places. */
  readonly hasLows: boolean;
}
function metricNow(): Metric | null {
  const layer = shownLayer();
  if (!layer) {
    const at = S.map.wind ? valueReader('speed') : null;
    return at && { key: 'wind', at, format: format().wind, min: -1, hasLows: true };
  }
  const { scale, step, below, tone, lows, ...info } = LAYERS[layer];
  const at = valueReader(layer);
  const min = below || tone ? -Infinity : scale().steps[0]! * 0.5;
  return at && { key: layer, at, format: info.format ?? step, min, hasLows: lows };
}

/** Half the width of a number, px. */
const halfOf = (words: string): number => words.length * 3.8 + 2;
export function drawNumbers(stage: Stage, c: CanvasRenderingContext2D, style: MapStyle, room: Room): void {
  const metric = S.map.numbers ? metricNow() : null;
  if (!metric) return;
  const wind = !shownLayer() && S.map.marks ? windNow() : null;
  const { w } = stage.size;
  c.textAlign = 'center';
  spread(stage.bounds(10), 1 / stage.view.k, GAP, (x, y) => {
    const value = metric.at(x, y);
    if (value === null || !Number.isFinite(value) || value < metric.min) return;
    const words = metric.format(value);
    const half = halfOf(words);
    const [dx, dy] = behind(wind?.(x, y) ?? null, half);
    const [px, py] = stage.at(x, y);
    const [left, base] = [px + dx, py + 4 + dy];
    const isIn = left >= half + 4 && left <= w - half - 4 && base >= 14;
    if (isIn && room.claim([left - half, base - 10, left + half, base + 3]))
      writeOn(c, style.number, words, left, base);
  });
  c.textAlign = 'left';
}
/** Beside a wind mark, on the side without feathers. */
function behind(blow: readonly [number, number] | null, half: number): readonly [dx: number, dy: number] {
  if (!blow) return [0, 0];
  const from = polar(...blow).from * RAD;
  return [-Math.sin(from) * (half + 5), 0.5 + Math.cos(from) * 13];
}

/* ---- highest and lowest in view, found when the map is at rest ---- */
/** Between two samples, and between two tags, px. The most tags of each kind. */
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
function samplesOf(stage: Stage, { at }: Metric, room: Room): readonly Value[] {
  const [right, floor] = edges(stage.size);
  const samples: Value[] = [];
  for (let py = 42; py < floor - 14; py += EVERY)
    for (let px = 16; px < right - 14; px += EVERY) {
      const [x, y] = stage.toWorld(px, py);
      const v = room.open([px, py, px + 1, py + 1]) ? at(x, y) : null;
      if (v !== null) samples.push({ x, y, v });
    }
  return samples;
}
function findPeaks(stage: Stage, metric: Metric, room: Room): void {
  const { view, size } = stage;
  const place = [view.x.toFixed(0), view.y.toFixed(0), view.k.toFixed(2), ...edges(size)];
  const key = [metric.key, S.t, heightKey(), dataKey(), ...place].join();
  if (key === found.key || stage.busy || S.scrub) return;
  const samples = samplesOf(stage, metric, room);
  const apart = APART / view.k;
  found = {
    key,
    highs: peaks(samples, true, apart, HIGHS, metric.min),
    lows: metric.hasLows ? peaks(samples, false, apart, LOWS) : []
  };
}
/** The first free place above the point, below it, or beside it. */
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
    const words = metric.format(v);
    const wide = words.length * 8.2 + 25;
    const box = placeTag(stage, at, wide, room);
    if (box) writePeak(c, words, at, [box[0] + 2, box[1] + 2], wide, isHigh);
  };
  for (const high of found.highs) write(high, true);
  for (const low of found.lows) write(low, false);
}
