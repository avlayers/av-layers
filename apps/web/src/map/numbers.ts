/** Values of the coloured layer, or of the wind, as numbers: on a grid, and the highest and lowest in view. */
import type { Field } from '@av/feed';
import {
  edges,
  PEAK,
  peaks,
  spread,
  textWidth,
  writeOn,
  writePeak,
  type Rect,
  type Room,
  type Stage,
  type Value
} from '@av/map';
import { Cache } from '@av/air/cache';
import { clamp, polar, towards } from '@av/air/math';
import { drawn, type MapStyle } from '@av/tokens';
import { format } from '../core/format.ts';
import { S, shownLayer } from '../core/state.ts';
import { isFlying } from './camera.ts';
import { heightKey, scalesOf, valueReader, windNow, xcKey } from './fields.ts';
import { LAYERS } from './layers.ts';
import { GAP } from './windmarks.ts';

interface Metric {
  readonly at: Field['at'];
  readonly format: (value: number) => string;
  /** Values from `least` and those down from `sinking` get a number. */
  readonly least: number;
  readonly sinking: number;
  /** Also tag the lowest places. */
  readonly hasLows: boolean;
}
function metricNow(): Metric | null {
  const layer = shownLayer();
  if (!layer) {
    const at = S.map.wind ? valueReader('speed') : null;
    return at && { at, format: format().wind, least: 0, sinking: -Infinity, hasLows: true };
  }
  const { step, tone, lows, ...info } = LAYERS[layer];
  const { up, down } = scalesOf(layer);
  const at = valueReader(layer);
  const first = up.steps[0]!;
  let least = first * 0.5;
  if (tone) least = 0;
  else if (layer === 'xc') least = first;
  const shown = down ? { least: first, sinking: -down.steps[0]! } : { least, sinking: -Infinity };
  return at && { at, format: info.format ?? step, ...shown, hasLows: lows };
}

export function drawNumbers(stage: Stage, c: CanvasRenderingContext2D, style: MapStyle, room: Room): void {
  const metric = metricNow();
  if (!metric) return;
  const wind = !shownLayer() && S.map.marks ? windNow() : null;
  const { w } = stage.size;
  c.textAlign = 'center';
  spread(stage.bounds(10), 1 / stage.view.k, GAP, (x, y) => {
    const value = metric.at(x, y);
    if (value == null || !Number.isFinite(value) || (value < metric.least && value > metric.sinking)) return;
    const words = metric.format(value);
    const half = textWidth(c, words, style.number.font) / 2 + 2;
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
  const [east, north] = towards(polar(...blow).from);
  return [-east * (half + 5), 0.5 + north * 13];
}

/* ---- highest and lowest in view, found when the map is at rest ---- */
/** Between two samples, and between two tags, px. The most tags of each kind. */
const EVERY = 13;
const APART = 105;
const HIGHS = 3;
const LOWS = 2;
interface Peaks {
  readonly key: string;
  readonly highs: readonly Value[];
  readonly lows: readonly Value[];
}
const found = new Cache<'last', Peaks>(1);
const metricKey = (): string =>
  `${shownLayer() ?? ''}|${S.model ?? ''}|${S.above}|${S.map.wind}|${heightKey()}|${xcKey()}`;
function samplesOf(stage: Stage, { at }: Metric, room: Room): readonly Value[] {
  const [right, floor] = edges(stage.size);
  const samples: Value[] = [];
  for (let py = 42; py < floor - 14; py += EVERY)
    for (let px = 16; px < right - 14; px += EVERY) {
      const [x, y] = stage.toWorld(px, py);
      const v = room.open([px, py, px + 1, py + 1]) ? at(x, y) : null;
      if (v != null) samples.push({ x, y, v });
    }
  return samples;
}
/** While the map or the time moves they are the last ones, unless the shown metric changes. */
function peaksIn(stage: Stage, metric: Metric, room: Room): Peaks {
  const key = metricKey();
  const last = found.get('last');
  if (last && last.key === key && (stage.busy || isFlying() || S.scrub)) return last;
  const { view, size } = stage;
  const place = [
    view.x.toFixed(0),
    view.y.toFixed(0),
    view.k.toFixed(2),
    ...edges(size),
    size.behind?.left,
    size.behind?.right,
    size.behind?.down
  ];
  const find = (): Peaks => {
    const samples = samplesOf(stage, metric, room);
    const apart = APART / view.k;
    return {
      key,
      highs: peaks(samples, true, apart, HIGHS, metric.least),
      lows: metric.hasLows ? peaks(samples, false, apart, LOWS) : []
    };
  };
  return found.of('last', find, [key, metric.at, metric.least, ...place]);
}
/** Between a place and its tag, around a tag, and between a tag and the edge of the map, px. */
const BESIDE = 9;
const AROUND = 2;
const RIM = 4;
/** The corner of the tag: the first free place above the point, below it, or beside it. */
function cornerOf(stage: Stage, [x, y]: readonly [number, number], width: number, room: Room) {
  const [right, floor] = edges(stage.size);
  if (x < 0 || x > right || y < 0 || y > floor) return null;
  const { height, ring } = PEAK;
  const corners = [
    [x - width / 2, y - BESIDE - height],
    [x - width / 2, y + BESIDE],
    [x + BESIDE, y - height / 2],
    [x - BESIDE - width, y - height / 2]
  ] as const;
  const isFree = ([left, top]: readonly [number, number]): boolean => {
    const box: Rect = [left - AROUND, top - AROUND, left + width + AROUND, top + height + AROUND];
    return box[1] > RIM && box[3] < floor && room.claim(box);
  };
  const corner = corners.map(([left, top]) => [clamp(left, RIM, right - width - RIM), top] as const).find(isFree);
  if (corner) room.take([x - ring - AROUND, y - ring - AROUND, x + ring + AROUND, y + ring + AROUND]);
  return corner ?? null;
}
export function drawPeaks(stage: Stage, c: CanvasRenderingContext2D, room: Room): void {
  const metric = metricNow();
  if (!metric) return;
  const { highs, lows } = peaksIn(stage, metric, room);
  const write = ({ x, y, v }: Value, isHigh: boolean): void => {
    const at = stage.at(x, y);
    const words = metric.format(v);
    const width = PEAK.before + textWidth(c, words, drawn.peak.font) + PEAK.after;
    const corner = cornerOf(stage, at, width, room);
    if (corner) writePeak(c, { at, words, isHigh, corner, width });
  };
  for (const high of highs) write(high, true);
  for (const low of lows) write(low, false);
}
