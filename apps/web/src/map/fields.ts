/** Colours and wind of the view, kept between frames. While time moves, two hours are blended, so nothing jumps by the hour. */
import { valueOf, type Field, type FieldId, type Reading, type WindField } from '@av/feed';
import { paintGrid, sampleGrid, type Stage, type ValueGrid } from '@av/map';
import { mix } from '@av/sky/math';
import { chosen, feed, feedVersion, viewBox } from '../core/world.ts';
import { shownT } from '../core/clockwork.ts';
import { S } from '../core/state.ts';
import { LAYERS, shownLayer, toned, type Colour } from './layers.ts';

const GAP = 13;
const SIZE = 6;
const MARGIN = 110;
const stamp = (): string => {
  const { model } = chosen();
  return `${model ?? ''}|${feedVersion()}`;
};

/* ---- the wind on the map ---- */
const winds = new Map<string, Reading<WindField>>();
function windField(t: number): Reading<WindField> {
  const { height } = S.map;
  const key = `${height.kind}${'metres' in height ? height.metres : ''}|${t}|${stamp()}|${viewBox().map(Math.round).join()}`;
  let field = winds.get(key);
  if (!field) {
    if (winds.size > 12) winds.clear();
    winds.set(key, (field = feed().wind(height, t, viewBox(), chosen())));
  }
  return field;
}
/** Why there is no wind to draw, or the reading for the whole hour. */
export const windReading = (): Reading<WindField> => windField(S.t);
/** Wind at the moment on the screen, m/s to the east and to the north. */
export function windNow(): ((x: number, y: number) => readonly [number, number] | null) | null {
  const t = shownT();
  const from = Math.floor(t);
  const share = t - from;
  const a = valueOf(windField(from));
  const b = share > 0.02 ? valueOf(windField(from + 1)) : null;
  if (!a) return null;
  if (!b) return (x, y) => a.at(x, y);
  return (x, y) => {
    const p = a.at(x, y);
    const q = b.at(x, y);
    return !p || !q ? (p ?? q) : [mix(p[0], q[0], share), mix(p[1], q[1], share)];
  };
}

/* ---- the colours ---- */
const fields = new Map<string, Reading<Field>>();
export function fieldAt(id: FieldId, t: number): Reading<Field> {
  const key = `${id}|${t}|${stamp()}|${viewBox().map(Math.round).join()}`;
  let field = fields.get(key);
  if (!field) {
    if (fields.size > 40) fields.clear();
    fields.set(key, (field = feed().field(id, t, viewBox(), chosen())));
  }
  return field;
}
export const layerReading = (id: Colour): Reading<unknown> => (id === 'speed' ? windReading() : fieldAt(id, S.t));
/** The layer's own value at a place and moment, in SI units. */
export function valueReader(id: Colour): ((x: number, y: number) => number | null) | null {
  if (id === 'speed') {
    const wind = windNow();
    return (
      wind &&
      ((x, y) => {
        const w = wind(x, y);
        return w && Math.hypot(...w);
      })
    );
  }
  const field = valueOf(fieldAt(id, S.t));
  return field && ((x, y) => field.at(x, y));
}

interface Held {
  readonly key: string;
  readonly grid: ValueGrid;
}
let grid: Held | null = null;
let next: Held | null = null;
let painted = '';
let canvas: HTMLCanvasElement | null = null;
let sizes: ValueGrid | null = null;
const covers = (
  { x0, y0, step, cols, rows }: ValueGrid,
  [a, b, c, d]: readonly [number, number, number, number]
): boolean => x0 <= a && y0 <= b && x0 + (cols - 1) * step >= c && y0 + (rows - 1) * step >= d;

/** The colours as they were painted last, for the view from the side: a picture and the square of the world it lies on. */
export function drawnColours(): {
  readonly key: string;
  readonly picture: HTMLCanvasElement;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
} | null {
  if (!canvas || !sizes || !shownLayer()) return null;
  const { x0, y0, step } = sizes;
  return {
    key: painted,
    picture: canvas,
    x: x0,
    y: y0,
    w: (canvas.width * step) / SIZE,
    h: (canvas.height * step) / SIZE
  };
}
/** Draws the coloured layer. Answers what the layer says when there is nothing to draw. */
export function drawColours(stage: Stage, id: Colour): Reading<unknown> {
  const c = stage.clear('colours');
  const t = shownT();
  const from = Math.floor(t);
  const share = Math.round((t - from) * 24) / 24;
  const { view } = stage;
  const scaled = LAYERS[id];
  const scale = scaled.scale();
  const read = (hour: number): Reading<{ at(x: number, y: number): number | null }> => {
    if (id !== 'speed') return fieldAt(id, hour);
    const wind = windField(hour);
    return wind.state === 'ready'
      ? {
          state: 'ready',
          value: {
            at: (x, y) => {
              const w = wind.value.at(x, y);
              return w && Math.hypot(...w);
            }
          }
        }
      : wind;
  };
  const height = id === 'speed' ? `${S.map.height.kind}${'metres' in S.map.height ? S.map.height.metres : ''}` : '';
  const step = 2 ** Math.round(Math.log2(GAP / view.k));
  const look = stage.bounds();
  const keyOf = (hour: number) => `${id}|${height}|${hour}|${stamp()}|${step}`;
  const sample = (hour: number, like: ValueGrid | null): ValueGrid | null => {
    const field = valueOf(read(hour));
    if (!field) return null;
    const at = (x: number, y: number) => {
      const v = field.at(x, y);
      return v === null ? null : toned(id, v);
    };
    if (!like) return sampleGrid(at, stage.bounds(MARGIN), view.k, GAP);
    const v = new Float32Array(like.cols * like.rows);
    for (let j = 0, n = 0; j < like.rows; j++)
      for (let i = 0; i < like.cols; i++, n++) v[n] = at(like.x0 + i * like.step, like.y0 + j * like.step) ?? NaN;
    return { ...like, v };
  };
  const reading = read(from);
  if (reading.state === 'blank') {
    grid = null;
    painted = '';
    return reading;
  }
  if (reading.state === 'ready' && (grid?.key !== keyOf(from) || !covers(grid.grid, look))) {
    const made = sample(from, null);
    grid = made && { key: keyOf(from), grid: made };
    next = null;
  }
  if (!grid) return reading;
  if (
    share &&
    (next?.key !== keyOf(from + 1) ||
      next.grid.x0 !== grid.grid.x0 ||
      next.grid.cols !== grid.grid.cols ||
      next.grid.y0 !== grid.grid.y0)
  ) {
    const made = sample(from + 1, grid.grid);
    next = made && { key: keyOf(from + 1), grid: made };
  }
  const now = [
    grid.key,
    grid.grid.x0,
    grid.grid.y0,
    grid.grid.cols,
    grid.grid.rows,
    next && share ? share : 0,
    scale.steps.join()
  ].join();
  if (now !== painted) {
    const { w, h, pixels } = paintGrid(grid.grid, SIZE, {
      scale,
      ...(scaled.below ? { below: scaled.below } : {}),
      ...(id === 'rain' ? { alpha: 190 } : {}),
      ...(next && share ? { next: { v: next.grid.v, share } } : {})
    });
    canvas ??= document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')!.putImageData(new ImageData(pixels, w, h), 0, 0);
    painted = now;
    sizes = grid.grid;
  }
  if (canvas && sizes) {
    const [x, y] = stage.at(sizes.x0, sizes.y0);
    const px = (sizes.step * view.k) / SIZE;
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';
    c.drawImage(canvas, x, y, canvas.width * px, canvas.height * px);
  }
  return reading;
}
