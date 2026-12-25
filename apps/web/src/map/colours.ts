/**
 * The coloured layer. It is sampled on a grid a little larger than the view, painted once, and moved with the map until it no longer
 * covers it. While time moves two hours are blended, so nothing jumps by the hour.
 */
import { valueOf, type Field } from '@av/feed';
import { paintGrid, sampleGrid, type Stage, type ValueGrid } from '@av/map';
import { shownT } from '../core/clockwork.ts';
import { S } from '../core/state.ts';
import { heightKey, layerAt, stamp } from './fields.ts';
import { LAYERS, shownLayer, toned, type Colour } from './layers.ts';

/** Pixels between samples, painted pixels for each, and how far the grid reaches over the view. */
const GAP = 13;
const SIZE = 6;
const MARGIN = 110;
/** Steps of an hour while two are blended. */
const BLENDS = 24;
/** Rain lets the land through. */
const RAIN_ALPHA = 190;

interface Sampled {
  /** Layer, height and forecast. Only the hour and the view may be older than the ones asked for. */
  readonly kind: string;
  readonly key: string;
  readonly grid: ValueGrid;
}
type Box = readonly [x0: number, y0: number, x1: number, y1: number];
const covers = ({ x0, y0, step, cols, rows }: ValueGrid, [left, top, right, bottom]: Box): boolean =>
  x0 <= left && y0 <= top && x0 + (cols - 1) * step >= right && y0 + (rows - 1) * step >= bottom;
const liesOn = (a: ValueGrid, b: ValueGrid): boolean =>
  a.x0 === b.x0 && a.y0 === b.y0 && a.cols === b.cols && a.rows === b.rows;
/** Values as the colours count them. */
const tonedAt =
  (id: Colour, { at }: Field): Field['at'] =>
  (x, y) => {
    const value = at(x, y);
    return value === null ? null : toned(id, value);
  };
/** The same places as another grid. */
const sampleLike = (read: Field['at'], like: ValueGrid): ValueGrid => ({
  ...like,
  v: Float32Array.from(
    { length: like.cols * like.rows },
    (_, n) => read(like.x0 + (n % like.cols) * like.step, like.y0 + Math.floor(n / like.cols) * like.step) ?? NaN
  )
});

/** A picture and the square of the world it lies on. */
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
/** The colours as they were painted last, for the view from the side. */
export const drawnColours = (): Drawn | null => (shownLayer() ? drawn : null);

/** Brings the samples of the hour up to date, and those of the next one while time moves. */
function sample(stage: Stage, id: Colour, hour: number, share: number): void {
  const { k } = stage.view;
  const step = 2 ** Math.round(Math.log2(GAP / k));
  const kind = [id, id === 'speed' ? heightKey() : '', S.model].join('|');
  const keyOf = (at: number) => [kind, at, stamp(), step].join('|');
  if (from?.kind !== kind) from = null;
  const field = valueOf(layerAt(id, hour));
  if (field && !(from?.key === keyOf(hour) && covers(from.grid, stage.bounds()))) {
    from = { kind, key: keyOf(hour), grid: sampleGrid(tonedAt(id, field), stage.bounds(MARGIN), k, GAP) };
    to = null;
  }
  if (!from || !share) return;
  if (to?.key === keyOf(hour + 1) && liesOn(to.grid, from.grid)) return;
  const next = valueOf(layerAt(id, hour + 1));
  to = next && { kind, key: keyOf(hour + 1), grid: sampleLike(tonedAt(id, next), from.grid) };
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
    ...(id === 'rain' ? { alpha: RAIN_ALPHA } : {}),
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
  /* while an hour loads the colours of the one before stay, and the key says that it loads */
  sample(stage, id, hour, share);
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
