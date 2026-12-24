/** A small still map for a card or a picture that leaves the phone: the shape of the land around one place, or around a line. */
import { valueOf } from '@av/feed';
import { landPicture } from '@av/map';
import { metresPerUnit, type Pos } from '@av/pilot';
import { f } from '@av/sky/math';
import { light } from '@av/tokens';
import { feed } from '../core/world.ts';

/** Picture points for each cell of ground. */
const CELL_PX = 2;
const held = new Map<string, string>();
/** SVG of `w` by `h`; `line` is drawn as a route, else the middle carries a flag. */
export function miniMap(middle: Pos, w: number, h: number, scale = 2.6, line: readonly Pos[] = []): string {
  const box = [
    middle[0] - w / 2 / scale,
    middle[1] - h / 2 / scale,
    middle[0] + w / 2 / scale,
    middle[1] + h / 2 / scale
  ] as const;
  const metres = (CELL_PX / scale) * metresPerUnit(middle[1]);
  const relief = valueOf(feed().relief(box, metres));
  const x = ([a]: Pos) => f((a - box[0]) * scale);
  const y = ([, b]: Pos) => f((b - box[1]) * scale);
  let land = `<rect width="${w}" height="${h}" fill="#e3e7df"/>`;
  if (relief && typeof document !== 'undefined') {
    const key = [...middle, w, h, scale].join();
    let url = held.get(key);
    if (!url) {
      const cols = Math.ceil(w / CELL_PX);
      const rows = Math.ceil(h / CELL_PX);
      const heights = Float32Array.from(
        { length: cols * rows },
        (_, n) =>
          relief.at(
            box[0] + ((n % cols) + 0.5) * (CELL_PX / scale),
            box[1] + (Math.floor(n / cols) + 0.5) * (CELL_PX / scale)
          ) ?? 0
      );
      url = landPicture({ cols, rows, metres, at: (i, j) => heights[j * cols + i]! }, 'stone').toDataURL(
        'image/jpeg',
        0.86
      );
      if (held.size > 6) held.clear();
      held.set(key, url);
    }
    land = `<image href="${url}" width="${w}" height="${h}" preserveAspectRatio="none"/>`;
  }
  const path = line.map((at, i) => `${i ? 'L' : 'M'}${x(at)} ${y(at)}`).join('');
  const route =
    (
      [
        ['#fff', 8.5],
        [light.plan, 4.6]
      ] as const
    )
      .map(
        ([color, wide]) =>
          `<path d="${path}" fill="none" stroke="${color}" stroke-width="${wide}" stroke-linejoin="round" stroke-linecap="round"/>`
      )
      .join('') +
    line
      .slice(0, -1)
      .map(at => `<circle cx="${x(at)}" cy="${y(at)}" r="5.500" fill="#fff" stroke="${light.plan}" stroke-width="3"/>`)
      .join('');
  const flag = `<g transform="translate(${f(w / 2 - 23)} ${f(h / 2 - 54)})"><path d="M23 54C11 38 3 30 3 20a20 20 0 0 1 40 0c0 10-8 18-20 34z" fill="${light.plan}" stroke="#fff" stroke-width="3"/><path d="M17 31V11.500M17 12h14l-3.500 5 3.500 5H17" fill="none" stroke="#fff" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/></g>`;
  return land + (line.length ? route : flag);
}
/** The same around a whole line. */
export function miniLine(points: readonly Pos[], w: number, h: number): string {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  return miniMap(
    [(x0 + x1) / 2, (y0 + y1) / 2],
    w,
    h,
    Math.min((w - 70) / (x1 - x0 || 1), (h - 56) / (y1 - y0 || 1), 3),
    points
  );
}
