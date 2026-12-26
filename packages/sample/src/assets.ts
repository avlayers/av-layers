/** Reads the files of the sample in Node, for tests and scripts. In a browser the bundler loads them. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { heightsFrom, type SampleAssets, type SampleMap, type SampleValleys } from './ground.ts';

const file = (name: string): string => join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', name);
export function sampleAssets(): SampleAssets {
  const png = PNG.sync.read(readFileSync(file('ground.png')));
  const grey = new Uint8Array(png.width * png.height);
  for (let i = 0; i < grey.length; i++) grey[i] = png.data[i * 4]!;
  return {
    heights: heightsFrom(grey),
    map: JSON.parse(readFileSync(file('map.json'), 'utf8')) as SampleMap,
    valleys: JSON.parse(readFileSync(file('valley.json'), 'utf8')) as SampleValleys
  };
}
