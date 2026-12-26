/** The picture over the ground of the 3D view: the colours of the layer or of the reach, and hatching where the map has no data. */
import type { Tint, World } from '@av/map/relief';
import { isDark, S } from '../core/state.ts';
import type { Area } from '../core/view.ts';
import { createColours } from '../map/colours.ts';
import { shownLayer } from '../map/layers.ts';
import { lostIn, lostKey, readValues } from '../map/nodata.ts';
import { areaOf, type Part } from './ground.ts';
import { hasPhoto } from './land.ts';
import { hatchLost } from './lost.ts';
import { reachOver } from './open.ts';

/** Side of the picture, px. */
const SIZE = 512;
const coloursOn: Readonly<Record<Part, ReturnType<typeof createColours>>> = {
  fine: createColours(),
  wide: createColours()
};

/** A picture over a part of the map, world units. */
interface Overlay {
  readonly key: unknown;
  readonly picture: CanvasImageSource;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
function paint(overlay: Overlay | null, { box }: Area, isLost: (x: number, y: number) => boolean): HTMLCanvasElement {
  const canvas = Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE });
  const pen = canvas.getContext('2d')!;
  const [x0, y0, x1] = box;
  const scale = SIZE / (x1 - x0);
  if (overlay) {
    const { picture, x, y, w, h } = overlay;
    pen.drawImage(picture, (x - x0) * scale, (y - y0) * scale, w * scale, h * scale);
  }
  hatchLost(pen, box, SIZE, isLost);
  return canvas;
}
export function tintOver(world: World, redraw: () => void): Tint {
  const reach = reachOver();
  const layer = reach ? null : shownLayer();
  const overlayOn = (part: Part): Overlay | null => {
    if (reach) return { ...reach, key: reach.picture, w: reach.size, h: reach.size };
    const area = areaOf(world, part);
    return layer && coloursOn[part](layer, { area, needed: area.box, sampled: area.box, redraw });
  };
  const overlays = { fine: overlayOn('fine'), wide: overlayOn('wide') };
  const ids = readValues();
  return {
    key: [overlays.fine?.key, overlays.wide?.key, lostKey(ids)],
    paint: part => paint(overlays[part], areaOf(world, part), lostIn(ids, areaOf(world, part))),
    opacity: reach ? 1 : S.map.opacity,
    multiplies: !reach && !isDark() && !hasPhoto()
  };
}
