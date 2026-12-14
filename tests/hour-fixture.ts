import { starReasonCode, type StarFactor } from '@av/soaring';
import type { FrameSample } from '@av/client';

/** A reason code from its factor, flags and v8 checks (`STAR_CHECK_*`). */
export const reasonCode = (factor: StarFactor, flags: number, checks = 0): number => starReasonCode({ status: 'valid', stars: 0, factor, flags, checks }) ?? 0;

/** One sampled layer: a value, or null for an unavailable one. */
const sampled = (value: number | null, status: 'valid' | 'hazard' = 'valid') =>
  ({ value, status: value === null && status === 'valid' ? 'unavailable' as const : status, support: 0, interpolated: false, surfaceId: 'gfs-native' });

/**
 * A sampled hour: its stars (stored value, `hazard` or `unavailable`), the reason's factor and flags (no reason layer for
 * a null factor; a number is the raw reason code, flags ignored), any further layers (null for unavailable) and the star
 * method v8 checks (reason bits 8-11: 1 low-level wind, 2 gusts, 4 wind aloft, 8 missing wind profile).
 */
export function starHour(stars: number | 'hazard' | 'unavailable', factor: StarFactor | number | null, flags = 0, layers: Record<string, number | null> = {}, checks = 0): FrameSample {
  const code = factor === null || typeof factor === 'number' ? factor : reasonCode(factor, flags, checks);
  return {
    id: 'f003', validTime: '2026-07-01T12:00:00Z', intervalStart: '2026-07-01T11:00:00Z', intervalEnd: '2026-07-01T12:00:00Z',
    layers: {
      'star-rating': stars === 'hazard' ? sampled(null, 'hazard') : sampled(stars === 'unavailable' ? null : stars),
      ...(code === null ? {} : { 'star-rating-reason': sampled(code) }),
      ...Object.fromEntries(Object.entries(layers).map(([layer, value]) => [layer, sampled(value)]))
    }
  };
}

type Raw = Record<'wind-gust-10m' | 'precip-rate' | 'cape-jkg' | 'storm-level', number | null>;
/** Per view: the card's hazard words, the day strip, the launch mark, the route's hazard, the readout's glyphs on a hatched cell (null: not hatched), the Windgram's bolt and the Meteogram's storm. */
interface HazardViews {
  readonly card: string; readonly strip: number | 'hazard' | null; readonly launch: 'clear' | 'hazard' | 'unknown'; readonly route: string | null;
  readonly readout: readonly string[] | null; readonly windgram: 2 | 3 | null; readonly meteogram: boolean;
}
export interface HazardCase {
  readonly name: string; readonly night?: boolean;
  /** The reason's factor, or a raw reason code (a factor index this client does not know). */
  readonly stars: number | 'hazard' | 'unavailable'; readonly factor: StarFactor | number; readonly flags: number;
  /** At the point: gust m/s, rain mm/h, CAPE J/kg and storm level; null where the build has no value. */
  readonly raw: Raw;
  readonly views: HazardViews;
  /**
   * The checks the hour could not make (`uncheckedText`): the card's `unchecked` glyph and tooltip, the Meteogram's `?` and,
   * on a hatched cell, the readout's `unchecked` glyph; absent where every named check was made.
   */
  readonly unchecked?: string;
  /**
   * On a build without the storm level (its frame drops the level): the launch mark, whose layer set then holds CAPE,
   * and the Meteogram's storm, from the CAPE-with-rain rule where the rating has no say. The Windgram draws no bolt.
   */
  readonly cape: Pick<HazardViews, 'launch' | 'meteogram'>;
}

const calm: Raw = { 'wind-gust-10m': 5, 'precip-rate': 0, 'cape-jkg': 100, 'storm-level': 0 };
/**
 * TEST-01 part 1: one hour per case and what each view shows. Named footprint exceptions: the route reads no storm
 * level; the launch also reads raw gust and rain at its point and drops CAPE where the build has a storm level; the
 * readout and the day strip show status only; the Windgram and Meteogram show storms only.
 */
export const HAZARD_CASES: readonly HazardCase[] = [
  { name: 'ring hour', stars: 1, factor: 'storm-nearby', flags: 1, raw: calm,
    views: { card: 'Storm nearby', strip: 1, launch: 'hazard', route: 'storm-nearby', readout: null, windgram: null, meteogram: false },
    cape: { launch: 'hazard', meteogram: false } },
  { name: 'hazard hour with the ring flag', stars: 'hazard', factor: 'gusts', flags: 1, raw: { ...calm, 'wind-gust-10m': 15 },
    views: { card: 'Gusts · Storm nearby', strip: 'hazard', launch: 'hazard', route: 'storm-nearby', readout: ['gust', 'storm'], windgram: null, meteogram: false },
    cape: { launch: 'hazard', meteogram: false } },
  { name: 'gust-only hazard', stars: 'hazard', factor: 'gusts', flags: 0, raw: { ...calm, 'wind-gust-10m': 15 },
    views: { card: 'Gusts', strip: 'hazard', launch: 'hazard', route: 'gusts', readout: ['gust'], windgram: null, meteogram: false },
    cape: { launch: 'hazard', meteogram: false } },
  { name: 'raw launch gust past the hazard on a rated hour', stars: 3, factor: 'climb', flags: 0, raw: { ...calm, 'wind-gust-10m': 15 },
    views: { card: '', strip: 3, launch: 'hazard', route: null, readout: null, windgram: null, meteogram: false },
    cape: { launch: 'hazard', meteogram: false } },
  // On a storm-level build the launch reads no CAPE, so missing CAPE under the cap reads as the stars read it; with CAPE in its set it is unknown.
  { name: 'missing CAPE below the 3-star cap', stars: 2, factor: 'climb', flags: 0, raw: { ...calm, 'cape-jkg': null }, unchecked: 'No CAPE data',
    views: { card: '', strip: 2, launch: 'clear', route: null, readout: null, windgram: null, meteogram: false },
    cape: { launch: 'unknown', meteogram: false } },
  { name: 'missing CAPE at the 3-star cap', stars: 3, factor: 'climb', flags: 0, raw: { ...calm, 'cape-jkg': null }, unchecked: 'No CAPE data',
    views: { card: '', strip: 3, launch: 'clear', route: null, readout: null, windgram: null, meteogram: false },
    cape: { launch: 'unknown', meteogram: false } },
  { name: 'missing CAPE above the 3-star cap', stars: 3, factor: 'hazard-data-missing', flags: 0, raw: { ...calm, 'cape-jkg': null }, unchecked: 'No CAPE data',
    views: { card: '', strip: 3, launch: 'unknown', route: 'hazard-data-missing', readout: null, windgram: null, meteogram: false },
    cape: { launch: 'unknown', meteogram: false } },
  { name: 'unavailable storm level', stars: 3, factor: 'climb', flags: 0, raw: { ...calm, 'storm-level': null }, unchecked: 'No storm data',
    views: { card: '', strip: 3, launch: 'unknown', route: null, readout: null, windgram: null, meteogram: false },
    cape: { launch: 'clear', meteogram: false } },
  // A2's missing checks. Wet: rain enough for a bolt with no CAPE leaves the storm level unknown too.
  { name: 'missing CAPE on a wet hour', stars: 2, factor: 'climb', flags: 0, raw: { ...calm, 'precip-rate': 0.5, 'cape-jkg': null, 'storm-level': null }, unchecked: 'No CAPE or storm data',
    views: { card: '', strip: 2, launch: 'unknown', route: null, readout: null, windgram: null, meteogram: false },
    cape: { launch: 'unknown', meteogram: false } },
  { name: 'missing gust', stars: 3, factor: 'hazard-data-missing', flags: 0, raw: { ...calm, 'wind-gust-10m': null }, unchecked: 'No gust data',
    views: { card: '', strip: 3, launch: 'unknown', route: 'hazard-data-missing', readout: null, windgram: null, meteogram: false },
    cape: { launch: 'unknown', meteogram: false } },
  // The route reads raw rain: a rated sample without it is incomplete.
  { name: 'missing rain', stars: 2, factor: 'climb', flags: 0, raw: { ...calm, 'precip-rate': null }, unchecked: 'No rain data',
    views: { card: '', strip: 2, launch: 'unknown', route: 'hazard-data-missing', readout: null, windgram: null, meteogram: false },
    cape: { launch: 'unknown', meteogram: false } },
  { name: 'missing gust and rain', stars: 3, factor: 'hazard-data-missing', flags: 0, raw: { ...calm, 'wind-gust-10m': null, 'precip-rate': null }, unchecked: 'No gust or rain data',
    views: { card: '', strip: 3, launch: 'unknown', route: 'hazard-data-missing', readout: null, windgram: null, meteogram: false },
    cape: { launch: 'unknown', meteogram: false } },
  { name: 'hazard hour with its storm level unknown', stars: 'hazard', factor: 'gusts', flags: 0, raw: { ...calm, 'wind-gust-10m': 15, 'storm-level': null }, unchecked: 'No storm data',
    views: { card: 'Gusts', strip: 'hazard', launch: 'hazard', route: 'gusts', readout: ['gust', 'unchecked'], windgram: null, meteogram: false },
    cape: { launch: 'hazard', meteogram: false } },
  { name: 'daytime bolt', stars: 'hazard', factor: 'storm', flags: 1 | 4, raw: { ...calm, 'precip-rate': 5, 'cape-jkg': 1500, 'storm-level': 3 },
    views: { card: 'Storm, model lightning', strip: 'hazard', launch: 'hazard', route: 'storm', readout: ['storm'], windgram: 3, meteogram: true },
    cape: { launch: 'hazard', meteogram: true } },
  // Without the storm level there is no bolt: its CAPE and rain stay under the Meteogram's rule.
  { name: 'night bolt', night: true, stars: 0, factor: 'night', flags: 0, raw: { ...calm, 'precip-rate': 0.5, 'cape-jkg': 800, 'storm-level': 2 },
    views: { card: 'Storm', strip: 0, launch: 'hazard', route: null, readout: null, windgram: 2, meteogram: true },
    cape: { launch: 'clear', meteogram: false } },
  { name: 'night storm by the CAPE rule', night: true, stars: 0, factor: 'night', flags: 0, raw: { ...calm, 'precip-rate': 2, 'cape-jkg': 1500 },
    views: { card: '', strip: 0, launch: 'hazard', route: null, readout: null, windgram: null, meteogram: false },
    cape: { launch: 'hazard', meteogram: true } },
  { name: 'WET drizzle', stars: 3, factor: 'climb', flags: 4, raw: { ...calm, 'precip-rate': 0.8 },
    views: { card: 'Rain', strip: 3, launch: 'clear', route: null, readout: null, windgram: null, meteogram: false },
    cape: { launch: 'clear', meteogram: false } },
  // Five stars show no limit, but the factor still decides: the route and launch read missing data, the Meteogram no CAPE storm.
  { name: '5 stars with hazard data missing', stars: 5, factor: 'hazard-data-missing', flags: 0, raw: calm,
    views: { card: '', strip: 5, launch: 'unknown', route: 'hazard-data-missing', readout: null, windgram: null, meteogram: false },
    cape: { launch: 'unknown', meteogram: false } },
  { name: '5 stars under high CAPE and rain', stars: 5, factor: 'climb', flags: 0, raw: { ...calm, 'precip-rate': 2, 'cape-jkg': 1500 },
    views: { card: '', strip: 5, launch: 'hazard', route: null, readout: null, windgram: null, meteogram: false },
    cape: { launch: 'hazard', meteogram: false } },
  // Code 20: factor index 20, past the 17 this client knows (a later writer's). The route reads it as missing data.
  { name: 'unknown factor index', stars: 3, factor: 20, flags: 0, raw: calm,
    views: { card: '', strip: 3, launch: 'clear', route: 'hazard-data-missing', readout: null, windgram: null, meteogram: false },
    cape: { launch: 'clear', meteogram: false } }
];
