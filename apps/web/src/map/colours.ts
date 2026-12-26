/**
 * The coloured layer. It is sampled on a grid, on the flat map one larger than the view, and painted once. While time is scrubbed, two hours
 * are blended.
 */
import { valueOf, type Field } from '@av/feed';
import { isCovering, paintGrid, sampleGrid, type Stage, type ValueGrid } from '@av/map';
import type { Box } from '@av/pilot';
import { shownT } from '../core/clockwork.ts';
import { S } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { viewArea, type Area } from '../core/view.ts';
import { dataKey, heightKey, layerAt, scalesOf } from './fields.ts';
import { toned, type Colour } from './layers.ts';

/** Painted pixels for each sample, and the margin of the grid around the view, px. */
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
interface Canvas {
  /** Where the layer is read. */
  readonly area: Area;
  /** What the picture has to cover, and what it covers when it is new: more, so that a small movement needs no new one. */
  readonly needed: Box;
  readonly sampled: Box;
  redraw(): void;
}
/** Keeps the last picture of an area. */
export function createColours() {
  let from: Sampled | null = null;
  let to: Sampled | null = null;
  let drawn: Drawn | null = null;
  /** Since when the colours are those of another hour, ms. */
  let outdatedSince: number | null = null;

  /** Updates the samples of the hour, and between two hours those of the next one. */
  function sample({ area, needed, sampled }: Canvas, id: Colour, hour: number, share: number): void {
    const { step } = area;
    const kind = [id, id === 'speed' ? heightKey() : '', S.model].join('|');
    const keyOf = (at: number) => [kind, at, dataKey(), step].join('|');
    if (from?.kind !== kind) from = null;
    const field = valueOf(layerAt(id, hour, area));
    if (field && !(from?.key === keyOf(hour) && isCovering(from.grid, needed))) {
      from = { kind, hour, key: keyOf(hour), grid: sampleGrid(tonedAt(id, field), sampled, step) };
      to = null;
    }
    if (!from || !share) return;
    if (to?.key === keyOf(hour + 1) && isWithin(to.grid, from.grid)) return;
    const next = valueOf(layerAt(id, hour + 1, area));
    to = next && { kind, hour: hour + 1, key: keyOf(hour + 1), grid: resample(tonedAt(id, next), from.grid) };
  }
  function isOutdated(shown: number, hour: number, redraw: () => void): boolean {
    if (shown === hour) {
      outdatedSince = null;
      return false;
    }
    if (dayOf(shown) !== dayOf(hour)) return true;
    if (outdatedSince === null) {
      outdatedSince = performance.now();
      setTimeout(redraw, OUTDATED_MS);
    }
    return performance.now() - outdatedSince >= OUTDATED_MS;
  }
  function paint(id: Colour, { key, grid }: Sampled, next: ValueGrid | null, share: number): Drawn {
    const { up: scale, down: below } = scalesOf(id);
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
  /** The colours of a layer at the current time; null without values. */
  return (id: Colour, canvas: Canvas): Drawn | null => {
    const t = shownT();
    const hour = Math.floor(t);
    const share = Math.round((t - hour) * BLENDS) / BLENDS;
    if (layerAt(id, hour, canvas.area).state === 'blank') from = null;
    else sample(canvas, id, hour, share);
    if (from && isOutdated(from.hour, hour, canvas.redraw)) from = null;
    drawn = from && paint(id, from, share && to ? to.grid : null, share);
    return drawn;
  };
}
const coloursOfMap = createColours();
let last: Drawn | null = null;
/** @internal */
export const drawnColours = (): Drawn | null => last;
export function drawColours(stage: Stage, id: Colour): void {
  const c = stage.clear('colours');
  const [needed, sampled] = [stage.bounds(), stage.bounds(MARGIN)];
  last = coloursOfMap(id, { area: viewArea(), needed, sampled, redraw: () => stage.redraw() });
  if (!last) return;
  const { picture, x, y, w, h } = last;
  const { k } = stage.view;
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
  c.drawImage(picture, ...stage.at(x, y), w * k, h * k);
}
