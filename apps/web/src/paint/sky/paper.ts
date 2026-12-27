/** The scale of heights of a sky. It is the same for the whole week, so days can be compared. */
import { isTowField, type Spot } from '@av/pilot';
import { read, valleyOf, type Hour } from '@av/sky';
import { clamp } from '@av/sky/math';
import { hourAt } from '../../core/forecast.ts';
import { DAYS } from '../../core/time.ts';
import { placeOf } from '../place.ts';

/** Free space below the lowest and above the highest height, for the rows of edges.ts, px. */
const FOOT = 16;
const HEAD = 30;
/** On flat ground the lowest hundred metres get more room. */
const FLAT_POWER = 0.56;
/** Hours that decide how high the lift of a day goes. */
const HIGHEST = [12, 14, 16] as const;
/** Free space above the lift and above a cumulus, of which this much is in the picture, m. */
const OVER = { lift: 420, cloud: 100 };
const CLOUD = 700;
/** Free space above the freezing level, m. The picture gets this much higher for it, as a share. */
const OVER_FREEZING = 150;
const HIGHER = 0.25;
/** The height that a picture of an hour has to reach. */
export function peakOf(hour: Hour): number {
  const cloud = read(hour).thermalCloud;
  return Math.max((hour.lift.top ?? 0) + OVER.lift, cloud ? Math.min(cloud.hi, cloud.lo + CLOUD) + OVER.cloud : 0);
}

interface Scale {
  readonly lo: number;
  readonly hi: number;
  /** Heights above a tow field. */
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
  const lo = spot.flat ? spot.alt : Math.min(valleyOf(place), spot.alt - 150);
  const days = Array.from({ length: DAYS }, (_, day) => day * 24);
  const hours = days.flatMap(midnight => HIGHEST.flatMap(hour => hourAt(spot, midnight + hour) ?? []));
  const highest = Math.max(spot.alt + 1250, lo + 2300, ...hours.map(peakOf));
  const limit = highest + (highest - lo) * HIGHER;
  const cold = hours.map(hour => (read(hour).freezingLevel ?? 0) + OVER_FREEZING).filter(z => z <= limit);
  return { lo, hi: Math.ceil(Math.max(highest, ...cold) / 100) * 100, flat: isTowField(spot) };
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
/** A finger this close to the launch means its height, px. */
const AT_LAUNCH = 8;
/** The height that a finger means, m above the sea. */
export function touchedAt(spot: Spot, y: number, h: number): number {
  const isAtLaunch = heightAt(spot, y + AT_LAUNCH, h) <= spot.alt && heightAt(spot, y - AT_LAUNCH, h) >= spot.alt;
  return isAtLaunch ? spot.alt : heightAt(spot, y, h);
}

/** Heights above flat ground with a wind mark, m. */
const TOW = [50, 150, 300, 500, 900, 1400] as const;
/** Round distances between two heights, m. */
const STEPS = [100, 250, 500, 1000] as const;
/** Least distance between two wind marks, across and up, px. */
const APART = { hours: 30, heights: 34 };
/** Every so many hours have marks and numbers. `wide` is the width of an hour, px. */
export const hourStep = (wide: number): number => Math.ceil(APART.hours / wide);
/** Heights with a wind mark. */
export function windHeights({ spot, scale: { lo, hi, flat }, h }: Paper): readonly number[] {
  if (flat) return TOW.map(up => spot.alt + up);
  const metres = (hi - lo) / (h - FOOT - HEAD);
  const every = STEPS.find(step => step >= metres * APART.heights) ?? 1000;
  const first = Math.ceil((lo + metres * 8) / every) * every;
  return Array.from({ length: Math.max(0, Math.floor((hi - first) / every) + 1) }, (_, i) => first + i * every);
}
