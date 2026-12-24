/** The air of the 3D view at one moment: sun, fog, cloud, storms, the lines on the slopes. It reads the same forecast as the flat map. */
import { valueOf, type Box } from '@av/feed';
import { latLon, type Pos } from '@av/pilot';
import { solarPosition } from '@av/solar';
import { read, type Air, type Hour } from '@av/sky';
import type { Moment, Puff, World } from '@av/map/relief';
import { FINE } from '@av/map/relief';
import { clamp } from '@av/sky/math';
import { dayOf, heldToDay, hourOf } from '../core/time.ts';
import { isDark, S } from '../core/state.ts';
import { chosen, clockNow, feed, weekOf } from '../core/world.ts';

const soft = (a: number, b: number, v: number): number => {
  const k = clamp((v - a) / (b - a));
  return k * k * (3 - 2 * k);
};
/** The same number for the same place, so clouds stay where they are while time moves. */
const steady = (i: number, j: number, k: number): number => {
  let n = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(k, 1274126177);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
};

export interface Weather {
  readonly t: number;
  readonly hour: Hour | null;
  readonly air: Air | null;
  readonly moment: Moment;
  readonly puffs: readonly Puff[];
  readonly bolts: readonly Puff[];
}
const whole = (t: number): number => dayOf(t) * 24 + heldToDay(Math.round(hourOf(t)));
const NO_LID = 3600;
const CLOSED = 0.35;
export function weatherAt(world: World, t: number, lines: boolean): Weather {
  const [x, y] = world.middle;
  const place = latLon(world.middle);
  const hour = valueOf(weekOf(place))?.at(whole(t)) ?? null;
  const air = hour && read(hour);
  const deck =
    air?.decks.filter(({ cover, level }) => cover > 0.06 && level !== 'high').sort((a, b) => b.cover - a.cover)[0] ??
    null;
  const box: Box = world.box(FINE);
  const field = (id: 'top' | 'base' | 'storm' | 'rain') => valueOf(feed().field(id, whole(t), box, chosen()));
  const top = field('top');
  const base = field('base');
  const storms = field('storm');
  const { lift } = air ?? {};
  const heap = air?.heap ?? null;
  const storm = (air?.storm ?? 0) >= 2;
  const lid = air?.lids.find(({ hi }) => hi < NO_LID) ?? null;
  const cover = heap?.cover ?? 0;
  const high = air?.veil ?? 0;
  const freeze = air?.freeze ?? null;
  const own = lift?.top ?? 0;
  const cloudBase = heap?.lo ?? null;
  const sun = solarPosition(place.lat, place.lon, clockNow().ms(t));
  const dull = Math.max(deck ? deck.cover * 0.85 : 0, storm ? 0.85 : 0, high * 0.35, cover * 0.2);
  const moment: Moment = {
    sun: { height: sun.elevationDeg, from: sun.azimuthDeg },
    dull,
    night: isDark(),
    wet: (hour?.rain ?? 0) > 0.3,
    lid: lid && { at: lid.onGround ? lid.hi : lid.lo, strength: clamp(lid.gain / 5, 0.25, 0.9) },
    deck: deck && { base: deck.lo, top: deck.hi, cover: deck.cover },
    storm: storm ? (cloudBase ?? own) : null,
    lines: lines
      ? [
          (lift?.climb ?? 0) >= 0.35 && !storm ? 1 : 0,
          cloudBase !== null && !(deck && deck.cover > CLOSED) ? 0.8 : 0,
          freeze !== null && freeze < 3500 ? 0.85 : 0
        ]
      : [0, 0, 0],
    heights: (px, py) => {
      const ceiling = base?.at(px, py) ?? cloudBase;
      return [Math.min(top?.at(px, py) ?? own, ceiling ?? Infinity), ceiling ?? 0, freeze ?? 0];
    }
  };

  /* how many clouds there are and how high they float is the forecast; where each one stands is not */
  const puffs: Puff[] = [];
  const half = FINE / 2 + 30;
  const spread = (gap: number, each: (at: Pos, i: number, j: number) => void) => {
    for (let j = Math.floor((y - half) / gap); j <= (y + half) / gap; j++)
      for (let i = Math.floor((x - half) / gap); i <= (x + half) / gap; i++)
        each([(i + 0.5 + (steady(i, j, 1) - 0.5) * 0.9) * gap, (j + 0.5 + (steady(i, j, 2) - 0.5) * 0.9) * gap], i, j);
  };
  const stormAt = (at: Pos): number => storms?.at(...at) ?? (storm ? (air?.storm ?? 0) : 0);
  const baseAt = (at: Pos): number => base?.at(...at) ?? cloudBase ?? own;
  if (storm)
    spread(58, (at, i, j) => {
      const k = stormAt(at);
      if (k >= 1.5 && steady(i, j, 5) < 0.62)
        puffs.push({ at, z: baseAt(at), wide: 2.1 + 0.8 * steady(i, j, 4), kind: 4, strength: 1 });
    });
  if (cover > 0.05 && !(deck && deck.cover > 0.5))
    spread(15, (at, i, j) => {
      if (stormAt(at) >= 1.5) return;
      const z = world.ground(...at);
      if (z === null) return;
      const over = soft(-300, 500, z - (hour?.ground ?? z) - 700);
      const k = clamp(
        (cover * (0.55 + 0.9 * over) - steady(i, j, 3) * (0.95 - 0.35 * over)) * 3.4
      ); /* more of them over high ground, where thermals start */
      if (k >= 0.15)
        puffs.push({
          at,
          z: baseAt(at),
          wide: (0.7 + 0.75 * steady(i, j, 4)) * (0.5 + 0.5 * k),
          kind: Math.floor(steady(i, j, 6) * 4) as 0 | 1 | 2 | 3,
          strength: Math.min(1, 0.5 + k)
        });
    });
  return {
    t,
    hour,
    air,
    moment,
    puffs: S.map.cloud || S.map.rain || S.pane ? puffs : [],
    bolts: puffs.filter(({ kind }) => kind === 4).slice(0, 9)
  };
}
/** Where it rains, as places with the ground, the cloud over it and the rate. */
export function showers(
  world: World,
  { hour, air, t }: Weather
): readonly { readonly at: Pos; readonly ground: number; readonly top: number; readonly rate: number }[] {
  if ((hour?.rain ?? 0) < 0.15 && (hour?.storm ?? 0) < 2) return [];
  const out: { at: Pos; ground: number; top: number; rate: number }[] = [];
  const n = 26;
  const [x0, y0] = world.box(FINE);
  const rain = valueOf(feed().field('rain', whole(t), world.box(FINE), chosen()));
  const base = [...(air?.decks ?? [])].sort((a, b) => a.lo - b.lo)[0]?.lo ?? air?.heap?.lo ?? null;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const at: Pos = [x0 + ((i + steady(i, j, 8)) / n) * FINE, y0 + ((j + steady(i, j, 9)) / n) * FINE];
      const rate = rain ? (rain.at(...at) ?? 0) : (hour?.rain ?? 0);
      const ground = world.ground(...at);
      if (ground === null || rate < 0.25 || steady(i, j, 10) > 0.3 + rate * 0.12) continue;
      out.push({ at, ground, top: Math.max(ground + 500, base ?? ground + 1500), rate });
    }
  return out;
}
