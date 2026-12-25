/** The clouds of the library on one sheet: four small ones, and a thundercloud under them. */
import { shapes } from '@av/sky';

const WIDE = 1024;
const HIGH = 512;
const small = [0, 1, 2, 3].map(i => shapes.cloud(100 + i * 200, 236, 168, 84 + i * 12, { seed: i * 7 + 2 }));
const tower = shapes.cloud(120, 494, 200, 196, { grey: true, seed: 5 });
const SHEET = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDE}" height="${HIGH}">${small.join('')}${tower}</svg>`;
/** null where the browser cannot draw it. */
export async function cloudSheet(): Promise<TexImageSource | null> {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(SHEET)}`;
  try {
    await image.decode();
  } catch {
    return null;
  }
  const canvas = Object.assign(document.createElement('canvas'), { width: WIDE, height: HIGH });
  canvas.getContext('2d')!.drawImage(image, 0, 0);
  return canvas;
}
