/** The picture over the ground of the 3D view: the colours of the layer, the reach of a glide, and hatching where the map has no data. */
import { valueOf, type Field } from '@av/feed';
import type { Rect } from '@av/map';
import type { Tint, World } from '@av/map/relief';
import type { Pos } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { mapStyle } from '@av/tokens';
import { S, shownLayer } from '../core/state.ts';
import { createColours, type Drawn } from '../map/colours.ts';
import { layerAt, xcHour } from '../map/fields.ts';
import { lostIn, summitsIn } from '../map/nodata.ts';
import { areaOf, type Part } from './ground.ts';
import { isLandDark } from './land.ts';
import { hatchLost, lostParts } from './lost.ts';
import { reachOver } from './open.ts';

/** Side of the picture, px: of colours, and with the edge of a reach. */
const SIZE = { colours: 512, reach: 1024 };
const coloursOn: Readonly<Record<Part, ReturnType<typeof createColours>>> = {
  fine: createColours(),
  wide: createColours()
};
/** The parts of the ground without data. They stay while the hour does. */
const lostOn = new Cache<Part, readonly Rect[]>(2);
const hazardOn = new WeakMap<Field, Map<string, readonly Rect[]>>();
const NO_HAZARD: readonly Rect[] = [];
function lostOver(world: World, part: Part, colours: Drawn | null): readonly Rect[] {
  const area = areaOf(world, part);
  const lost = lostIn(area);
  const make = (): readonly Rect[] => [...lostParts(area.box, lost.at), ...summitsIn(colours)];
  return lostOn.of(part, make, [...area.box, ...lost.fields, colours?.grid]);
}
function hazardOver(world: World, part: Part): readonly Rect[] {
  if (shownLayer() !== 'xc') return NO_HAZARD;
  const area = areaOf(world, part);
  const field = valueOf(layerAt('xc', xcHour(), area));
  const check = field?.hazardAt;
  if (!field || !check) return NO_HAZARD;
  let byBox = hazardOn.get(field);
  if (!byBox) {
    byBox = new Map();
    hazardOn.set(field, byBox);
  }
  const key = `${part}|${area.box.join(',')}`;
  let rects = byBox.get(key);
  if (!rects) {
    rects = lostParts(area.box, check);
    byBox.set(key, rects);
  }
  return rects;
}

export function tintOver(world: World, redraw: () => void): Tint {
  const layer = shownLayer();
  const reach = reachOver();
  const isDark = isLandDark();
  const colours = (part: Part): Drawn | null => {
    const area = areaOf(world, part);
    return layer && coloursOn[part](layer, { area, needed: area.box, sampled: area.box, isDark, redraw });
  };
  const overlays = { fine: colours('fine'), wide: colours('wide') };
  const lost = { fine: lostOver(world, 'fine', overlays.fine), wide: lostOver(world, 'wide', overlays.wide) };
  const hazard = { fine: hazardOver(world, 'fine'), wide: hazardOver(world, 'wide') };
  const size = SIZE[reach ? 'reach' : 'colours'];
  return {
    key: [overlays.fine, overlays.wide, S.map.opacity, reach?.key, lost.fine, lost.wide, hazard.fine, hazard.wide],
    paint(part) {
      const area = areaOf(world, part);
      const [x0, y0, x1] = area.box;
      const k = size / (x1 - x0);
      const at = (x: number, y: number): Pos => [(x - x0) * k, (y - y0) * k];
      const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
      const pen = canvas.getContext('2d')!;
      const overlay = overlays[part];
      pen.globalAlpha = S.map.opacity;
      if (overlay) pen.drawImage(overlay.picture, ...at(overlay.x, overlay.y), overlay.w * k, overlay.h * k);
      pen.globalAlpha = 1;
      reach?.paint(pen, { k, at });
      hatchLost(pen, area.box, size, lost[part]);
      if (hazard[part].length)
        hatchLost(pen, area.box, size, hazard[part], (isDark ? mapStyle.dark : mapStyle.light).xcHazard);
      return canvas;
    },
    /* the blue of a reach without a layer covers the land */
    multiplies: !isDark && !(reach && !layer)
  };
}
