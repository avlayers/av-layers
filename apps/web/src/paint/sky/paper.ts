/** The scale of heights of a sky. It is the same for the whole week, so days can be compared. */
import type { Spot } from '@av/pilot';
import { valleyOf } from '@av/sky';
import { clamp } from '@av/sky/math';
import { hourAt } from '../../core/forecast.ts';
import { DAYS } from '../../core/time.ts';
import { placeOf } from '../place.ts';

/** Free space below the lowest and above the highest height, px. */
const FOOT = 9;
const HEAD = 8;
/** On flat ground the lowest hundred metres get more room. */
const FLAT_POWER = 0.56;
/** Hours that decide how high the lift of a day goes. */
const MIDDAY = [12, 14, 16] as const;

interface Scale {
  readonly lo: number;
  readonly hi: number;
  readonly flat: boolean;
}
export interface Paper {
  readonly spot: Spot;
  readonly scale: Scale;
  readonly w: number;
  readonly h: number;
  /** From a height to px. */
  y(z: number): number;
}

export function scaleOf(spot: Spot): Scale {
  const place = placeOf(spot);
  const valley = place.landing ?? valleyOf(place);
  const lo = spot.flat ? spot.alt : Math.min(valley, spot.alt - 150);
  const days = Array.from({ length: DAYS }, (_, day) => day * 24);
  const tops = days.flatMap(midnight => MIDDAY.map(hour => hourAt(spot, midnight + hour)?.lift.top ?? 0));
  const hi = Math.max(spot.alt + 1250, Math.max(spot.alt, ...tops) + 420, lo + 2300);
  return { lo, hi: Math.ceil(hi / 100) * 100, flat: spot.flat };
}
export function paperOf(spot: Spot, w: number, h: number): Paper {
  const scale = scaleOf(spot);
  const { lo, hi, flat } = scale;
  const room = h - FOOT - HEAD;
  return {
    spot,
    scale,
    w,
    h,
    y: z => h - FOOT - clamp((z - lo) / (hi - lo), 0, 1.2) ** (flat ? FLAT_POWER : 1) * room
  };
}
/** The height at a position on a sheet `h` px high. */
export function heightAt(spot: Spot, y: number, h: number): number {
  const { lo, hi, flat } = scaleOf(spot);
  const share = Math.max(0, (h - FOOT - clamp(y, 2, h - FOOT)) / (h - FOOT - HEAD));
  return lo + (hi - lo) * share ** (flat ? 1 / FLAT_POWER : 1);
}

/** Heights above flat ground with a wind mark, m. */
const TOW = [50, 150, 300, 500, 900, 1400] as const;
/** Least distance between two marks, and from the launch, which has its own, px. */
const APART = 27;
const FROM_LAUNCH = 21;
/** Heights with a wind mark: every 500 m, or every 1,000 m where that would be too close. */
export function windHeights({ spot, scale: { lo, hi, flat }, h }: Paper): readonly number[] {
  if (flat) return TOW.map(up => spot.alt + up);
  const metres = (hi - lo) / h;
  const every = metres * APART > 500 ? 1000 : 500;
  const heights: number[] = [];
  for (let z = Math.ceil((lo + 260) / every) * every; z < hi - 130; z += every)
    if (Math.abs(z - spot.alt) > metres * FROM_LAUNCH) heights.push(z);
  return heights;
}
