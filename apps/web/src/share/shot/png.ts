/** A shared picture as a file. */
import { light, type ColorName } from '@av/tokens';
import { SHOT_W, type Shot } from './card.ts';

/** Colours by name become colours by value: a file cannot read the page's stylesheet. */
const plainColors = (svg: string): string =>
  svg.replace(/var\(--wm-([\w-]+)\)/g, (_, name: string) => light[name as ColorName] ?? light.ink);
/** Three times as sharp as the screen shows it. */
const SCALE = 3;
export async function pngOf({ svg, h }: Shot): Promise<Blob> {
  const image = new Image();
  const url = URL.createObjectURL(new Blob([plainColors(svg)], { type: 'image/svg+xml' }));
  try {
    image.src = url;
    await image.decode();
  } finally {
    URL.revokeObjectURL(url);
  }
  const canvas = Object.assign(document.createElement('canvas'), { width: SHOT_W * SCALE, height: h * SCALE });
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((done, fail) => {
    canvas.toBlob(blob => (blob ? done(blob) : fail(new Error('No picture'))), 'image/png');
  });
}
