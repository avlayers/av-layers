/** The texture of the clouds in the 3D view. */
import { CLOUD_BOXES, CLOUD_SHEET, type CloudKind } from '@av/map/relief';
import { shapes } from '@av/sky';
import { drawing } from '@av/sky/svg';
import { rasterised } from '../paint/raster.ts';

/** Space below a cloud for its soft edge, px. */
const UNDER = 20;
type Look = NonNullable<Parameters<typeof shapes.cloud>[4]>;
/** A cloud in the middle of its box. */
function drawn(kind: CloudKind, w: number, h: number, look: Look): string {
  const box = CLOUD_BOXES[kind];
  return shapes.cloud(box.x + box.w / 2, box.y + box.h - UNDER, w, h, look);
}
/** Null if the browser cannot draw it. */
export function cloudSheet(): Promise<TexImageSource | null> {
  const small = ([0, 1, 2, 3] as const).map(kind => drawn(kind, 168, 84 + kind * 12, { seed: kind * 7 + 2 }));
  const tower = drawn('tower', 200, 196, { grey: true, seed: 5 });
  const { w, h } = CLOUD_SHEET;
  return rasterised(drawing('', { width: w, height: h }, small.join('') + tower)).catch(() => null);
}
