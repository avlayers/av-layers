/** Small still maps for cards: the land around a place. */
import { valueOf, whole } from '@av/feed';
import { landPicture, sampleGrid } from '@av/map';
import { metresPerUnit, type Pos } from '@av/pilot';
import { Cache } from '@av/air/cache';
import { path, placed, rect } from '@av/sky/svg';
import { feed } from '@av/state';
import { land as lands, plainLand } from '@av/tokens';

/** Width of a sample of the ground, px. */
const CELL_PX = 2;
/** Scale around a place, px per unit. */
const PLAIN_SCALE = 2.6;
interface View {
  readonly middle: Pos;
  readonly w: number;
  readonly h: number;
  readonly scale: number;
}
const cornerOf = ({ middle: [x, y], w, h, scale }: View): Pos => [x - w / 2 / scale, y - h / 2 / scale];

const pictures = new Cache<string, string>(40);
/** The land as a data URL. Null while its heights load, and in tests without a canvas. */
const landUrl = (view: View): string | null =>
  pictures.of([...view.middle, view.w, view.h, view.scale].join(), () => paintLand(view));
function paintLand(view: View): string | null {
  const { middle, w, h, scale } = view;
  const [x0, y0] = cornerOf(view);
  const cell = CELL_PX / scale;
  const metres = cell * metresPerUnit(middle[1]);
  const relief = valueOf(whole(feed().relief([x0, y0, x0 + w / scale, y0 + h / scale], metres)));
  if (!relief || typeof document === 'undefined') return null;
  const cols = Math.ceil(w / CELL_PX);
  const rows = Math.ceil(h / CELL_PX);
  const places = { x0: x0 + cell / 2, y0: y0 + cell / 2, step: cell, cols, rows };
  const { v: heights } = sampleGrid((x, y) => relief.at(x, y), places);
  const land = landPicture({ cols, rows, metres, heights }, lands[plainLand]);
  return land.toDataURL('image/jpeg', 0.86);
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
/** SVG, `w` by `h` px: the land around a place, and the same with a pin. */
export const miniLand = (middle: Pos, w: number, h: number, scale: number): string => landArt({ middle, w, h, scale });
export function miniMap(middle: Pos, w: number, h: number): string {
  const view = { middle, w, h, scale: PLAIN_SCALE };
  return landArt(view) + pinArt(view);
}
