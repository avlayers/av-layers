/**
 * The coloured layer. It is sampled on a grid larger than the view, painted once, and moved with the map while it covers the view. While
 * time is scrubbed, two hours are blended.
 */
import { valueOf, type Field } from '@av/feed';
import { isCovering, paintGrid, sampleGrid, type Stage, type ValueGrid } from '@av/map';
import { shownT } from '../core/clockwork.ts';
import { S } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { dataKey, heightKey, layerAt } from './fields.ts';
import { LAYERS, shownLayer, toned, type Colour } from './layers.ts';

/** Between two samples, painted pixels for each, and the margin of the grid around the view, px. */
const GAP = 13;
const SIZE = 6;
const MARGIN = 110;
/** Steps between two hours. */
const BLENDS = 24;
/** While an hour loads, the colours of another hour of its day stay for this long, ms. */
const OUTDATED_MS = 300;

interface Sampled {
  /** Layer, height and forecast. The hour and the view can be older than the requested ones. */
  readonly kind: string;
  readonly hour: number;
  readonly key: string;
  readonly grid: ValueGrid;
}
const isWithin = (a: ValueGrid, b: ValueGrid): boolean =>
  a.x0 === b.x0 && a.y0 === b.y0 && a.cols === b.cols && a.rows === b.rows;
/** Values in the units of the colour scale. */
const tonedAt =
  (id: Colour, { at }: Field): Field['at'] =>
  (x, y) => {
    const value = at(x, y);
    return value == null ? null : toned(id, value);
  };
/** Samples at the places of another grid. */
const resample = (read: Field['at'], like: ValueGrid): ValueGrid => ({
  ...like,
  v: Float32Array.from(
    { length: like.cols * like.rows },
    (_, n) => read(like.x0 + (n % like.cols) * like.step, like.y0 + Math.floor(n / like.cols) * like.step) ?? NaN
  )
});

/** A picture and the area of the map it covers. */
interface Drawn {
  /** Changes with the picture. */
  readonly key: string;
  readonly picture: HTMLCanvasElement;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
let from: Sampled | null = null;
let to: Sampled | null = null;
let drawn: Drawn | null = null;
/** The last picture, for the 3D view. */
export const drawnColours = (): Drawn | null => (shownLayer() ? drawn : null);

/** Updates the samples of the hour, and between two hours those of the next one. */
function sample(stage: Stage, id: Colour, hour: number, share: number): void {
  const { k } = stage.view;
  const step = 2 ** Math.round(Math.log2(GAP / k));
  const kind = [id, id === 'speed' ? heightKey() : '', S.model].join('|');
  const keyOf = (at: number) => [kind, at, dataKey(), step].join('|');
  if (from?.kind !== kind) from = null;
  const field = valueOf(layerAt(id, hour));
  if (field && !(from?.key === keyOf(hour) && isCovering(from.grid, stage.bounds()))) {
    from = { kind, hour, key: keyOf(hour), grid: sampleGrid(tonedAt(id, field), stage.bounds(MARGIN), k, GAP) };
    to = null;
  }
  if (!from || !share) return;
  if (to?.key === keyOf(hour + 1) && isWithin(to.grid, from.grid)) return;
  const next = valueOf(layerAt(id, hour + 1));
  to = next && { kind, hour: hour + 1, key: keyOf(hour + 1), grid: resample(tonedAt(id, next), from.grid) };
}
/** Since when the colours are those of another hour, ms. */
let outdatedSince: number | null = null;
function isOutdated(stage: Stage, shown: number, hour: number): boolean {
  if (shown === hour) {
    outdatedSince = null;
    return false;
  }
  if (dayOf(shown) !== dayOf(hour)) return true;
  if (outdatedSince === null) {
    outdatedSince = performance.now();
    setTimeout(() => stage.redraw(), OUTDATED_MS);
  }
  return performance.now() - outdatedSince >= OUTDATED_MS;
}
function paint(id: Colour, { key, grid }: Sampled, next: ValueGrid | null, share: number): Drawn {
  const { scale: scaleOf, below } = LAYERS[id];
  const scale = scaleOf();
  const { x0, y0, cols, rows, step } = grid;
  const now = [key, x0, y0, cols, rows, next ? share : 0, scale.steps.join()].join();
  if (drawn?.key === now) return drawn;
  const { w, h, pixels } = paintGrid(grid, SIZE, {
    scale,
    ...(below ? { below } : {}),
    ...(next ? { next: { v: next.v, share } } : {})
  });
  const picture = drawn?.picture ?? document.createElement('canvas');
  Object.assign(picture, { width: w, height: h });
  picture.getContext('2d')!.putImageData(new ImageData(pixels, w, h), 0, 0);
  return { key: now, picture, x: x0, y: y0, w: (w * step) / SIZE, h: (h * step) / SIZE };
}
export function drawColours(stage: Stage, id: Colour): void {
  const c = stage.clear('colours');
  const t = shownT();
  const hour = Math.floor(t);
  const share = Math.round((t - hour) * BLENDS) / BLENDS;
  if (layerAt(id, hour).state === 'blank') {
    from = null;
    drawn = null;
    return;
  }
  sample(stage, id, hour, share);
  if (from && isOutdated(stage, from.hour, hour)) from = null;
  if (!from) {
    drawn = null;
    return;
  }
  drawn = paint(id, from, share && to ? to.grid : null, share);
  const { picture, x, y, w, h } = drawn;
  const { k } = stage.view;
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
  c.drawImage(picture, ...stage.at(x, y), w * k, h * k);
}
