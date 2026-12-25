/** Small still maps for cards and shared pictures: the land around a place or a line. */
import { valueOf, whole } from '@av/feed';
import { landPicture } from '@av/map';
import { metresPerUnit, type Pos } from '@av/pilot';
import { shapes } from '@av/sky';
import { circle, path, placed, rect } from '@av/sky/svg';
import { feed } from '../core/feed.ts';

/** Width of a sample of the ground, px. */
const CELL_PX = 2;
/** Scale around a place, and the largest one around a line, px per unit. */
const PLAIN_SCALE = 2.6;
const MOST_SCALE = 3;
/** Free space around a line: both sides, and top and bottom, px. */
const ROOM = [70, 56] as const;
const MOST_PICTURES = 6;
interface View {
  readonly middle: Pos;
  readonly w: number;
  readonly h: number;
  readonly scale: number;
}
const cornerOf = ({ middle: [x, y], w, h, scale }: View): Pos => [x - w / 2 / scale, y - h / 2 / scale];

const pictures = new Map<string, string>();
/** The land as a data URL. Null while its heights load, and in tests without a canvas. */
function landUrl(view: View): string | null {
  const { middle, w, h, scale } = view;
  const key = [...middle, w, h, scale].join();
  const cached = pictures.get(key);
  if (cached) return cached;
  const [x0, y0] = cornerOf(view);
  const cell = CELL_PX / scale;
  const metres = cell * metresPerUnit(middle[1]);
  const relief = valueOf(whole(feed().relief([x0, y0, x0 + w / scale, y0 + h / scale], metres)));
  if (!relief || typeof document === 'undefined') return null;
  const cols = Math.ceil(w / CELL_PX);
  const rows = Math.ceil(h / CELL_PX);
  const heights = Float32Array.from(
    { length: cols * rows },
    (_, n) => relief.at(x0 + ((n % cols) + 0.5) * cell, y0 + (Math.floor(n / cols) + 0.5) * cell) ?? 0
  );
  const land = landPicture({ cols, rows, metres, at: (i, j) => heights[j * cols + i]! }, 'stone');
  const url = land.toDataURL('image/jpeg', 0.86);
  if (pictures.size > MOST_PICTURES) pictures.clear();
  pictures.set(key, url);
  return url;
}
function landArt(view: View): string {
  const { w, h } = view;
  const url = landUrl(view);
  return url
    ? `<image href="${url}" width="${w}" height="${h}" preserveAspectRatio="none"/>`
    : rect('no-land', { width: w, height: h });
}
const pinArt = ({ w, h }: View): string =>
  placed(
    { x: w / 2 - 23, y: h / 2 - 54 },
    path('map-pin', 'M23 54C11 38 3 30 3 20a20 20 0 0 1 40 0c0 10-8 18-20 34z') +
      path('map-pin-flag', 'M17 31V11.5M17 12h14l-3.5 5 3.5 5H17')
  );
function lineArt(view: View, line: readonly Pos[]): string {
  const [x0, y0] = cornerOf(view);
  const points = line.map(([x, y]) => [(x - x0) * view.scale, (y - y0) * view.scale] as const);
  const d = shapes.polyline(points);
  const turns = points.slice(0, -1).map(([x, y]) => circle('track-turn', x, y, 5.5));
  return path('track halo', d) + path('track', d) + turns.join('');
}

/** SVG, `w` by `h` px: the land around a place, and the same with a pin. */
export const miniLand = (middle: Pos, w: number, h: number, scale: number): string => landArt({ middle, w, h, scale });
export function miniMap(middle: Pos, w: number, h: number): string {
  const view = { middle, w, h, scale: PLAIN_SCALE };
  return landArt(view) + pinArt(view);
}
/** The land around a line, with the line. */
export function miniLine(points: readonly Pos[], w: number, h: number): string {
  const range = (axis: 0 | 1): readonly [least: number, most: number] => {
    const values = points.map(at => at[axis]);
    return [Math.min(...values), Math.max(...values)];
  };
  const [x0, x1] = range(0);
  const [y0, y1] = range(1);
  const [beside, above] = ROOM;
  const scale = Math.min((w - beside) / (x1 - x0 || 1), (h - above) / (y1 - y0 || 1), MOST_SCALE);
  const view: View = { middle: [(x0 + x1) / 2, (y0 + y1) / 2], w, h, scale };
  return landArt(view) + lineArt(view, points);
}
