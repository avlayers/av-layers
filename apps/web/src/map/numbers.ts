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
import type { Pos } from '@av/pilot';
import { shapes } from '@av/sky';
import { format, S, shownLayer } from '@av/state';
import { drawn, mapStyle, type MapStyle } from '@av/tokens';
import { isFlying } from './camera.ts';
import { heightKey, scalesOf, valueReader, windNow, xcKey } from './fields.ts';
import { LAYERS } from './layers.ts';
import { mapMoment } from './tools.ts';
import { GAP, LABEL_GAP, type Barb } from './windmarks.ts';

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

export function drawNumbers(
  stage: Stage,
  room: Room,
  { onLand, onColours }: { onLand: MapStyle; onColours: MapStyle },
  barbs?: readonly Barb[]
): void {
  const layer = shownLayer();
  const metric = S.map.numbers ? metricNow() : null;
  const c = stage.sheet('top');
  const [right, floor] = edges(stage.size);
  /** Centre each value on its sample, or just downwind of the foot of its barb. */
  const write = (style: MapStyle, [x, y]: Pos, words: string, from?: number): void => {
    if (x < 0 || y < 0 || x > right || y > floor) return;
    const half = textWidth(c, words, style.number.font) / 2 + 2;
    const [east, north] = from === undefined ? [0, 0] : towards(from);
    const left = x - east * Math.min(half + 4, 13);
    const base = y + 4 + north * 13;
    if (left < half + 4 || left > right - half - 4 || base < 14 || base > floor - 4) return;
    /* A speed without a visible barb can be mistaken for the value of the coloured layer. */
    if (from !== undefined && !room.fits([x - 2, y - 2, x + 2, y + 2])) return;
    if (room.claim([left - half, base - 11, left + half, base + 3])) writeOn(c, style.number, words, left, base);
  };
  c.textAlign = 'center';
  const windValues = !layer || layer === 'speed';
  if (barbs) {
    const { wind, halfFeather } = format();
    /* Values can include calm rings. Speeds alone labels only shafts, as in v1. */
    const least = windValues && metric ? metric.least : Infinity;
    for (const { at, mark } of barbs)
      if (mark.speed >= least || shapes.halfFeathers(mark.speed, halfFeather))
        write(onColours, at, wind(mark.speed), mark.from);
  }
  if (metric && !(barbs && windValues)) {
    const wind = !layer && S.map.marks ? windNow() : null;
    /* On satellite too, keep field values dark and the speeds on the barbs light. */
    const style = barbs ? mapStyle.light : onLand;
    /* Doubling the grid step puts field values halfway between rows of labelled barbs. */
    spread(stage.bounds(10), 1 / stage.view.k, barbs ? LABEL_GAP * 2 : GAP, (x, y) => {
      const value = metric.at(x, y);
      if (value == null || !Number.isFinite(value) || (value < metric.least && value > metric.sinking)) return;
      const blow = wind?.(x, y);
      write(style, stage.at(x, y), metric.format(value), blow ? polar(...blow).from : undefined);
    });
  }
  c.textAlign = 'left';
}

/* ---- highest and lowest in view, found when the map is at rest ---- */
/** Between two samples, and between two tags, px. The most tags of each kind. */
const EVERY = 13;
const APART = 105;
const HIGHS = 3;
const LOWS = 2;
interface Peaks {
  readonly key: string;
  readonly time: number;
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
/** Defer another peak search during motion. Only show peaks of the current field. */
function peaksIn(stage: Stage, metric: Metric, room: Room): Peaks | null {
  const key = metricKey();
  const last = found.get('last');
  const time = mapMoment();
  if (last && last.key === key) {
    if (S.scrub && last.time !== time) return null;
    if (stage.busy || isFlying()) return last.time === time ? last : null;
  }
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
      time,
      highs: peaks(samples, true, apart, HIGHS, metric.least),
      lows: metric.hasLows ? peaks(samples, false, apart, LOWS) : []
    };
  };
  return found.of('last', find, [key, time, metric.at, metric.least, ...place]);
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
  const shown = peaksIn(stage, metric, room);
  if (!shown) return;
  const { highs, lows } = shown;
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
