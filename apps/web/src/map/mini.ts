/** A small still map for a card or a picture that leaves the phone: the shape of the land around one place, or around a line. */
import { valueOf, whole } from '@av/feed';
import { INKS, landPicture } from '@av/map';
import { metresPerUnit, type Pos } from '@av/pilot';
import { f } from '@av/sky/math';
import { light } from '@av/tokens';
import { feed } from '../core/world.ts';

/** Picture points for each cell of ground, a side. */
const CELL_PX = 2;
/** Pixels per unit around one place, and at most around a line. */
const PLAIN_SCALE = 2.6;
const MOST_SCALE = 3;
/** Room beside a line, px. */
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
/** The land as an address of a picture. null while its heights load, and where there is no canvas. */
function landUrl(view: View): string | null {
  const { middle, w, h, scale } = view;
  const key = [...middle, w, h, scale].join();
  const held = pictures.get(key);
  if (held) return held;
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
    : `<rect width="${w}" height="${h}" fill="${INKS.stone.back}"/>`;
}
const flagArt = ({ w, h }: View): string =>
  `<g transform="translate(${f(w / 2 - 23)} ${f(h / 2 - 54)})"><path d="M23 54C11 38 3 30 3 20a20 20 0 0 1 40 0c0 10-8 18-20 34z" fill="${light.plan}" stroke="#fff" stroke-width="3"/><path d="M17 31V11.500M17 12h14l-3.500 5 3.500 5H17" fill="none" stroke="#fff" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/></g>`;
function lineArt(view: View, line: readonly Pos[]): string {
  const [x0, y0] = cornerOf(view);
  const points = line.map(([x, y]) => [f((x - x0) * view.scale), f((y - y0) * view.scale)] as const);
  const path = `M${points.map(point => point.join(' ')).join('L')}`;
  const stroke = (color: string, width: number): string =>
    `<path d="${path}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="round"/>`;
  const turns = points.slice(0, -1);
  return (
    stroke('#fff', 8.5) +
    stroke(light.plan, 4.6) +
    turns
      .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="5.500" fill="#fff" stroke="${light.plan}" stroke-width="3"/>`)
      .join('')
  );
}

/** SVG of `w` by `h`: the land around a place, and the same with a flag on it. */
export const miniLand = (middle: Pos, w: number, h: number, scale: number): string => landArt({ middle, w, h, scale });
export function miniMap(middle: Pos, w: number, h: number, scale = PLAIN_SCALE): string {
  const view = { middle, w, h, scale };
  return landArt(view) + flagArt(view);
}
/** The same around a whole line. */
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
