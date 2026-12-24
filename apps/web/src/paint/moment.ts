/** The air between two hours, so a finger on the clock moves the wing smoothly. Pictures of weather stay on whole hours. */
import { facts, windOver, type Blow, type Spot } from '@av/pilot';
import { mix, polar } from '@av/sky/math';
import type { Storm } from '@av/sky';
import { hourAt } from './place.ts';

export interface Moment {
  readonly wind: Blow | null;
  readonly gust: number | null;
  readonly climb: number;
  readonly top: number;
  readonly base: number | null;
  readonly storm: Storm;
}
const blend = (a: number | null, b: number | null, k: number): number | null =>
  a === null || b === null ? (k < 0.5 ? a : b) : mix(a, b, k);
const between = <T>(t: number, at: (t: number) => T): readonly [T, T, number] => {
  const a = Math.floor(t);
  const k = t - a;
  const from = at(a);
  return [from, k ? at(a + 1) : from, k];
};

export function windBetween(spot: Spot, z: number, t: number): Blow | null {
  const [a, b, k] = between(t, hour => {
    const air = hourAt(spot, hour);
    return air && windOver(air, z);
  });
  if (!a || !b) return k < 0.5 ? a : b;
  const part = (blow: Blow): readonly [number, number] => {
    const to = ((blow.from + 180) * Math.PI) / 180;
    return [Math.sin(to) * blow.speed, Math.cos(to) * blow.speed];
  };
  const [au, av] = part(a);
  const [bu, bv] = part(b);
  return polar(mix(au, bu, k), mix(av, bv, k));
}
export function momentOf(spot: Spot, t: number): Moment {
  const [a, b, k] = between(t, hour => {
    const air = hourAt(spot, hour);
    return air && facts(air, spot);
  });
  const near = k < 0.5 ? a : b;
  return {
    wind: windBetween(spot, spot.alt + 30, t),
    gust: blend(a?.gust ?? null, b?.gust ?? null, k),
    climb: blend(a?.climb ?? null, b?.climb ?? null, k) ?? 0,
    top: blend(a?.top ?? spot.alt, b?.top ?? spot.alt, k) ?? spot.alt,
    base: blend(a?.base ?? null, b?.base ?? null, k),
    storm: near?.storm ?? 0
  };
}
