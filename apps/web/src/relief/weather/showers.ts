/** Where it rains. */
import { FINE, type World } from '@av/map/relief';
import type { Pos } from '@av/pilot';
import { isStormy } from '@av/sky';
import { chance } from '@av/sky/math';
import { fieldOver, type Weather } from './index.ts';

interface Shower {
  readonly at: Pos;
  readonly ground: number;
  /** The cloud it falls out of, m. */
  readonly top: number;
}
/** Places to a side of the square. */
const SIDE = 26;
/** Less rain than this over the middle is none, and at a place it does not show, mm/h. */
const DRY = 0.15;
const SHOWS = 0.25;
/** Without a cloud in the forecast it falls from this high, and always from at least that, m over the ground. */
const FROM = 1500;
const LEAST = 500;
const SALT = { x: 8, y: 9, share: 10 };
export function showers(world: World, { hour, air, t }: Weather): readonly Shower[] {
  if ((hour?.rain ?? 0) < DRY && !isStormy(hour?.storm)) return [];
  const [west, north] = world.box(FINE);
  const rain = fieldOver(world, 'rain', t);
  const lowest = Math.min(...(air?.decks ?? []).map(({ lo }) => lo));
  const base = Number.isFinite(lowest) ? lowest : (air?.heap?.lo ?? null);
  return Array.from({ length: SIDE * SIDE }, (_, i) => [i % SIDE, Math.floor(i / SIDE)] as const).flatMap(
    ([column, row]): readonly Shower[] => {
      const at: Pos = [
        west + ((column + chance(column, row, SALT.x)) / SIDE) * FINE,
        north + ((row + chance(column, row, SALT.y)) / SIDE) * FINE
      ];
      const rate = rain ? (rain.at(...at) ?? 0) : (hour?.rain ?? 0);
      const ground = world.ground(...at);
      /* the harder it rains, the closer the lines */
      if (ground === null || rate < SHOWS || chance(column, row, SALT.share) > 0.3 + rate * 0.12) return [];
      return [{ at, ground, top: Math.max(ground + LEAST, base ?? ground + FROM) }];
    }
  );
}
