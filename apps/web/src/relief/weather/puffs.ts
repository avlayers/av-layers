/** Clouds over the square. How many there are and how high they float is the forecast; where each one stands is not. */
import { FINE, type Puff, type World } from '@av/map/relief';
import type { Pos } from '@av/pilot';
import { RULES, type Air } from '@av/sky';
import { chance, clamp, soft } from '@av/sky/math';

interface Sky {
  readonly air: Air | null;
  /** 0 to 3: how stormy it is over a place, and how high the cloud floats there, m. */
  stormAt(at: Pos): number;
  baseAt(at: Pos): number;
}
/** One place in a loose grid, always the same one, so clouds stay where they are while time moves. */
interface Place {
  readonly at: Pos;
  /** 0 to 1, as if by chance; another one for every `salt`. */
  luck(salt: number): number;
}
/** Clouds stand this far beyond the square too, units. */
const BEYOND = 30;
/** How far a cloud stands from the middle of its cell, share of the cell. */
const LOOSE = 0.9;
/** Every number of a chance has its own salt. */
const SALT = { x: 1, y: 2, share: 3, wide: 4, tower: 5, kind: 6 };
/** From this storminess on it is a tower. */
const TOWER = 1.5;

function places({ middle: [x, y] }: World, gap: number): readonly Place[] {
  const half = FINE / 2 + BEYOND;
  const cells = (middle: number): readonly number[] => {
    const first = Math.floor((middle - half) / gap);
    return Array.from({ length: Math.floor((middle + half) / gap) - first + 1 }, (_, i) => first + i);
  };
  return cells(y).flatMap(row =>
    cells(x).map((column): Place => {
      const luck = (salt: number): number => chance(column, row, salt);
      const put = (cell: number, salt: number): number => (cell + 0.5 + (luck(salt) - 0.5) * LOOSE) * gap;
      return { at: [put(column, SALT.x), put(row, SALT.y)], luck };
    })
  );
}
export const towersOver = (world: World, { stormAt, baseAt }: Sky): readonly Puff[] =>
  places(world, 58)
    .filter(({ at, luck }) => stormAt(at) >= TOWER && luck(SALT.tower) < 0.62)
    .map(({ at, luck }) => ({ at, z: baseAt(at), wide: 2.1 + 0.8 * luck(SALT.wide), kind: 4, strength: 1 }));

export function puffsOver(world: World, { air, stormAt, baseAt }: Sky): readonly Puff[] {
  const cover = air?.heap?.cover ?? 0;
  const isClosed = air?.decks.some(deck => deck.level !== 'high' && deck.cover > RULES.coverBroken) ?? false;
  if (cover <= RULES.coverMin || isClosed) return [];
  return places(world, 15).flatMap(({ at, luck }): readonly Puff[] => {
    const ground = world.ground(...at);
    if (ground === null || stormAt(at) >= TOWER) return [];
    /* more of them over high ground, where thermals start */
    const isHigh = soft(-300, 500, ground - (air?.hour.ground ?? ground) - 700);
    const strength = clamp((cover * (0.55 + 0.9 * isHigh) - luck(SALT.share) * (0.95 - 0.35 * isHigh)) * 3.4);
    if (strength < 0.15) return [];
    return [
      {
        at,
        z: baseAt(at),
        wide: (0.7 + 0.75 * luck(SALT.wide)) * (0.5 + 0.5 * strength),
        kind: Math.floor(luck(SALT.kind) * 4) as 0 | 1 | 2 | 3,
        strength: Math.min(1, 0.5 + strength)
      }
    ];
  });
}
