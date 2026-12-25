/** The places in the 3D view where it rains. */
import { FINE, type World } from '@av/map/relief';
import type { Pos } from '@av/pilot';
import { isWet } from '@av/sky';
import { cellRandom } from '@av/sky/math';
import { fieldOver, type Weather } from './index.ts';

interface Shower {
  readonly at: Pos;
  readonly ground: number;
  /** Height of the cloud, m. */
  readonly top: number;
}
/** Number of places on each side of the area. */
const SIDE = 26;
/** Without a cloud in the forecast it falls from this height, and always from at least the second one, m above the ground. */
const FROM = 1500;
const MIN = 500;
const SALT = { x: 8, y: 9, share: 10 };
export function showers(world: World, { hour, air, t }: Weather): readonly Shower[] {
  const [west, north] = world.box(FINE);
  const rain = fieldOver(world, 'rain', t);
  const lowest = Math.min(...(air?.decks ?? []).map(({ lo }) => lo));
  const base = Number.isFinite(lowest) ? lowest : (air?.thermalCloud?.lo ?? null);
  return Array.from({ length: SIDE * SIDE }, (_, i) => [i % SIDE, Math.floor(i / SIDE)] as const).flatMap(
    ([column, row]): readonly Shower[] => {
      const at: Pos = [
        west + ((column + cellRandom(column, row, SALT.x)) / SIDE) * FINE,
        north + ((row + cellRandom(column, row, SALT.y)) / SIDE) * FINE
      ];
      const rate = rain ? (rain.at(...at) ?? 0) : (hour?.rain ?? 0);
      const ground = world.ground(...at);
      /* more lines in stronger rain */
      if (ground === null || !isWet(rate) || cellRandom(column, row, SALT.share) > 0.3 + rate * 0.12) return [];
      return [{ at, ground, top: Math.max(ground + MIN, base ?? ground + FROM) }];
    }
  );
}
