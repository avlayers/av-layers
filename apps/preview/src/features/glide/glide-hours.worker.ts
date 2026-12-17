import { glidePath, solveGlide } from './glide-model';
import type { WindField } from './glide-wind';

export type HourTerrain = Omit<Parameters<typeof solveGlide>[0], 'eastMs' | 'northMs'> & { index: number };
let terrain: HourTerrain;

/** The Clock's hour marks only need the pin. Stop when its best path is settled and keep the grid off the message queue. */
self.onmessage = ({ data }: MessageEvent<HourTerrain | WindField>) => {
  if ('ground' in data) { terrain = data; return; }
  const { index } = terrain;
  const result = solveGlide({ ...terrain, field: data, eastMs: 0, northMs: 0 }, index);
  const path = glidePath(result, index);
  if (!path.length && result.missingWind) self.postMessage(null);
  else self.postMessage(path, { transfer: [path.buffer] });
};
