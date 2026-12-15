import { solveGlide } from './glide-model';

export type ReachJob = Omit<Parameters<typeof solveGlide>[0], 'ground'> & { ground?: Float32Array };
let ground: Float32Array;

// Retain the terrain once per launch. Each hour sends only its wind and wing settings.
self.onmessage = ({ data }: MessageEvent<ReachJob>) => {
  if (data.ground) ground = data.ground;
  const result = solveGlide({ ...data, ground });
  self.postMessage(result, { transfer: [result.arrival.buffer, result.parent.buffer] });
};
