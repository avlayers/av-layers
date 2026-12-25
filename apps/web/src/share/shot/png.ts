/** A shared picture as a PNG. */
import { rasterised } from '../../paint/raster.ts';
import type { Shot } from './card.ts';

/** Pixels of the file for each px. */
const SCALE = 3;
export async function pngOf({ svg }: Shot): Promise<Blob> {
  const canvas = await rasterised(svg, SCALE);
  return new Promise((done, fail) => {
    canvas.toBlob(blob => (blob ? done(blob) : fail(new Error('The picture could not be drawn'))), 'image/png');
  });
}
