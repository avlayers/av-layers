/** The texture of the clouds in the 3D view: four small ones in a row, and a thundercloud below. */
import { shapes } from '@av/sky';
import { drawing } from '@av/sky/svg';
import { rasterised } from '../paint/raster.ts';

const WIDE = 1024;
const HIGH = 512;
/** Null if the browser cannot draw it. */
export function cloudSheet(): Promise<TexImageSource | null> {
  const small = [0, 1, 2, 3].map(i => shapes.cloud(100 + i * 200, 236, 168, 84 + i * 12, { seed: i * 7 + 2 }));
  const tower = shapes.cloud(120, 494, 200, 196, { grey: true, seed: 5 });
  return rasterised(drawing('', { width: WIDE, height: HIGH }, small.join('') + tower)).catch(() => null);
}
