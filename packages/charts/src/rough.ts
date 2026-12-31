/** A forecast several days ahead, written in coarse steps. */
import type { Format, Units } from '@av/pilot';
import type { Wind } from '@av/air';

/** How many of the usual steps one coarse step has: 5 km/h, 5 mph or 1 m/s, 1 m/s or 100 ft/min, and 250 m or 1000 ft. */
const WIND: Readonly<Record<Units['wind'], number>> = { 'km/h': 5, mph: 5, 'm/s': 10 };
const CLIMB: Readonly<Record<Units['climb'], number>> = { 'm/s': 10, 'ft/min': 5 };
const HEIGHT: Readonly<Record<Units['height'], number>> = { m: 25, ft: 20 };

/** From one of eight directions. */
export function roughWind({ units, step }: Format, { speed, from }: Wind): Wind {
  const coarse = step * WIND[units.wind];
  return { speed: Math.round(speed / coarse) * coarse, from: (Math.round(from / 45) * 45) % 360 };
}
export function roughClimb({ units, turns, climb }: Format, rate: number): string {
  const coarse = turns.climb * CLIMB[units.climb];
  return `~${Number(climb(Math.round(rate / coarse) * coarse))}`;
}
/** Counted from `from`, m; null for the sea. Above a launch it is never rounded up. */
export function roughHeight({ units, turns, height, heightFrom }: Format, z: number, from: number | null): string {
  const coarse = turns.low * HEIGHT[units.height];
  const steps = from === null ? Math.round(z / coarse) : Math.floor((z - from) / coarse);
  return steps ? `~${heightFrom((from ?? 0) + steps * coarse, from)}` : `<${height(coarse)}`;
}
