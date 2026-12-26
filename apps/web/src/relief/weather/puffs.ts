/** Single clouds in the 3D view. Their number and height are from the forecast; their positions are arbitrary. */
import { FINE, type Puff, type World } from '@av/map/relief';
import type { Pos } from '@av/pilot';
import { isCeiling, RULES, type Air } from '@av/sky';
import { cellRandom, clamp, smoothstep } from '@av/sky/math';

interface Sky {
  readonly air: Air | null;
  /** Storm risk at a place, 0 to 3, and height of the cloud base there, m. */
  stormAt(at: Pos): number;
  baseAt(at: Pos): number;
}
/** A place in an irregular grid. It is fixed, so clouds do not jump while the time moves. */
interface Place {
  readonly at: Pos;
  /** Pseudo-random number from 0 to 1 for each `salt`. */
  random(salt: number): number;
}
/** Clouds continue this far beyond the area, world units. */
const BEYOND = 30;
/** Greatest offset of a cloud in its cell, as a share of the cell. */
const LOOSE = 0.9;
const SALT = { x: 1, y: 2, share: 3, wide: 4, tower: 5, kind: 6 };
/** Storm risk from which there are thunderclouds. */
const TOWER = 1.5;

function places({ middle: [x, y] }: World, gap: number): readonly Place[] {
  const half = FINE / 2 + BEYOND;
  const cells = (middle: number): readonly number[] => {
    const first = Math.floor((middle - half) / gap);
    return Array.from({ length: Math.floor((middle + half) / gap) - first + 1 }, (_, i) => first + i);
  };
  return cells(y).flatMap(row =>
    cells(x).map((column): Place => {
      const luck = (salt: number): number => cellRandom(column, row, salt);
      const put = (cell: number, salt: number): number => (cell + 0.5 + (luck(salt) - 0.5) * LOOSE) * gap;
      return { at: [put(column, SALT.x), put(row, SALT.y)], random: luck };
    })
  );
}
export const towersOver = (world: World, { stormAt, baseAt }: Sky): readonly Puff[] =>
  places(world, 58)
    .filter(({ at, random }) => stormAt(at) >= TOWER && random(SALT.tower) < 0.62)
    .map(({ at, random }) => ({ at, z: baseAt(at), wide: 2.1 + 0.8 * random(SALT.wide), kind: 4, strength: 1 }));

export function puffsOver(world: World, { air, stormAt, baseAt }: Sky): readonly Puff[] {
  const cover = air?.thermalCloud?.cover ?? 0;
  const isClosed = air?.decks.some(deck => deck.level !== 'high' && isCeiling(deck.cover)) ?? false;
  if (cover <= RULES.coverMin || isClosed) return [];
  return places(world, 15).flatMap(({ at, random }): readonly Puff[] => {
    const ground = world.ground(...at);
    if (ground === null || stormAt(at) >= TOWER) return [];
    /* more over high ground */
    const isHigh = smoothstep(-300, 500, ground - (air?.hour.ground ?? ground) - 700);
    const strength = clamp((cover * (0.55 + 0.9 * isHigh) - random(SALT.share) * (0.95 - 0.35 * isHigh)) * 3.4);
    if (strength < 0.15) return [];
    return [
      {
        at,
        z: baseAt(at),
        wide: (0.7 + 0.75 * random(SALT.wide)) * (0.5 + 0.5 * strength),
        kind: Math.floor(random(SALT.kind) * 4) as 0 | 1 | 2 | 3,
        strength: Math.min(1, 0.5 + strength)
      }
    ];
  });
}
