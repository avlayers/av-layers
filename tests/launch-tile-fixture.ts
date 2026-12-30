import { deflateRawSync } from 'node:zlib';
import type { GeoPoint, PinnedBuild } from '@av/client';
import { encodeLaunchTile, LAUNCH_INTERPOLATED, LAUNCH_READ } from '@av/contracts/launch-file';

/** Distinguishable PGE and OSM forecasts at one spot, plus its neighbour one E5 step east. */
export function launchBytes({ manifest }: PinnedBuild, { lat, lon }: GeoPoint) {
  const x = Math.round(lon * 1e5), y = Math.round(lat * 1e5), frames = manifest.frames.map(frame => frame.id);
  const hours = 3 * frames.length;
  return deflateRawSync(encodeLaunchTile({
    model: manifest.model, buildId: manifest.buildId, sites: 'test', frames, layers: ['wind-gust-10m'], pge: 2, osm: 1,
    latE5: Int32Array.of(y, y, y), lonE5: Int32Array.of(x, x + 1, x), groundM: Float32Array.of(1400, 1500, 2300),
    aloftMps: new Float32Array(hours).fill(5), aloftFromDeg: new Float32Array(hours).fill(270),
    values: [Float32Array.from({ length: hours }, (_, i) => 5 + Math.floor(i / frames.length))],
    states: [new Uint8Array(hours)], marks: [new Uint8Array(hours).fill(LAUNCH_READ).fill(LAUNCH_READ | LAUNCH_INTERPOLATED, 2 * frames.length)]
  }));
}
