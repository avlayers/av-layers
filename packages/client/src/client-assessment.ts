import { PRECIP_LIGHTNING, PRECIP_STORM } from '@av/contracts/wind-data';
import type { LayerId } from '@av/contracts/layers';
import { decodeStarReason, shownStars, STAR_FLAG_STORM, STAR_FLAG_UNSTABLE, STAR_FLAG_WET, type StarFactor } from '@av/soaring';
import type { FrameSample, PinnedBuild } from './client-types.ts';

/**
 * One hour at one point as every view judges it: `assessHour` reads the star cell, its reason code, the storm level and
 * the raw gust, rain and CAPE once; the card, day strip, launch marks, route, readout, Meteogram and Windgram each
 * project the same record.
 */

/** A hazard to fly in; `storm-ring` is a storm within the star rating's ring of a rated cell. */
type Hazard = { readonly id: 'storm'; readonly level: 2 | 3 | null }
  | { readonly id: 'storm-nearby' | 'storm-ring' | 'showers' | 'rain' | 'gusts' | 'wind-low' | 'wind-aloft' };
type HazardId = Hazard['id'];
/** What a view may show that never makes a launch red: unstable air, a storm-risk cap, rain under the hazard threshold. */
type Advisory = 'unstable' | 'storm-risk' | 'wet';
/** A check the hour could not make: `reason` an unreadable reason code, `wind-profile` (star method v8) null band winds. */
type MissingCheck = 'gust' | 'rain' | 'cape' | 'storm' | 'reason' | 'wind-profile';
/** A raw layer the frame did not ask for, asked for without a value, or its value. */
type Reading<T> = { readonly state: 'unread' } | { readonly state: 'missing' } | ({ readonly state: 'value' } & T);
/** The cell's storm level: none on a build without the layer, unknown where the build could not decide. */
type StormLevel = { readonly kind: 'absent' } | { readonly kind: 'unknown' } | { readonly kind: 'level'; readonly level: 0 | 2 | 3 };
/** Where the star cell was read: the nearest native cell (`/samples`), a fine pack's resampled cell, or a route pack's native donor. */
export type Footprint = 'nearest-native' | 'bilinear' | 'pack-donor';

export interface HourAssessment {
  readonly status: 'valid' | 'hazard' | 'unavailable';
  /** Shown stars, to the half star; null for a hazard or without a value. */
  readonly stars: number | null;
  /** What caps the stars (never on 5 stars), or the hazard's factor. */
  readonly limit: StarFactor | null;
  /** Storm first. */
  readonly hazards: readonly Hazard[];
  readonly advisories: readonly Advisory[];
  readonly missing: readonly MissingCheck[];
  /** `read`: the reason holds every wind hazard and the wind-profile check (star method v8); `unknown` before, where it names the first wind hazard only. */
  readonly windChecks: 'read' | 'unknown';
  readonly gust: Reading<{ readonly kmh: number; readonly support: 'instant' | 'interval-max' }>;
  readonly rain: Reading<{ readonly mmPerHour: number }>;
  readonly stormLevel: StormLevel;
  /** Null for a frame read without its build. */
  readonly source: { readonly modelId: string; readonly buildId: string; readonly frame: string | null; readonly footprint: Footprint } | null;
}

/** Reason flags from star method v8 (code bits 8-11): every wind hazard the column met, and a missing wind profile. */
const WIND_FLAGS: readonly (readonly [number, HazardId])[] = [[8, 'wind-low'], [16, 'gusts'], [32, 'wind-aloft']];
const FLAG_WIND_PROFILE_MISSING = 64;
const WIND_CHECKS_METHOD_VERSION = 8;
/** A hazard factor whose cell is the storm, so the storm flag names no further ring. */
export const STORMY: ReadonlySet<StarFactor | null> = new Set(['storm', 'storms', 'storm-nearby', 'showers']);
/** Factors that name a hazard of their own. */
const FACTOR_HAZARDS: ReadonlySet<StarFactor | null> = new Set(['storm-nearby', 'showers', 'rain', 'gusts', 'wind-low', 'wind-aloft']);

type Frame = Pick<FrameSample, 'layers'> & Partial<Pick<FrameSample, 'id'>>;

const value = (frame: Frame, layer: LayerId): Reading<{ value: number }> => {
  const cell = frame.layers[layer];
  return !cell ? { state: 'unread' } : cell.status === 'valid' && cell.value !== null ? { state: 'value', value: cell.value } : { state: 'missing' };
};

/** The hour's star status and shown stars alone, for status-only views (day strip, rail, outlook). */
export function hourStars(frame: Pick<FrameSample, 'layers'>): Pick<HourAssessment, 'status' | 'stars'> {
  const cell = frame.layers['star-rating'];
  return cell?.status === 'hazard' ? { status: 'hazard', stars: null }
    : cell?.status === 'valid' && cell.value !== null ? { status: 'valid', stars: shownStars(cell.value) } : { status: 'unavailable', stars: null };
}

const windChecksRead = (build: PinnedBuild | null): boolean =>
  Number(/-v(\d+)$/.exec(build?.manifest.descriptors.layers['star-rating']?.methodId ?? '')?.[1] ?? 0) >= WIND_CHECKS_METHOD_VERSION;

/**
 * The hour at `frame`, read from `build` (null without one: no source, wind checks unknown). An unrated hour has no
 * reason; the storm flag on a rated cell, or on a hazard cell that is not itself a storm or showers, is a `storm-ring`.
 */
export function assessHour(frame: Frame, build: PinnedBuild | null, footprint: Footprint = 'nearest-native'): HourAssessment {
  const { status, stars } = hourStars(frame);
  const reason = frame.layers['star-rating-reason'];
  const decoded = status !== 'unavailable' && reason?.status === 'valid' && reason.value !== null ? decodeStarReason(reason.value) : null;
  const factor = decoded?.factor ?? null, flags = decoded?.flags ?? 0, limit = stars === 5 ? null : factor;
  const storm = value(frame, 'storm-level');
  const stormLevel: StormLevel = storm.state === 'unread' ? { kind: 'absent' } : storm.state === 'missing' ? { kind: 'unknown' }
    : { kind: 'level', level: storm.value >= PRECIP_LIGHTNING ? 3 : storm.value >= PRECIP_STORM ? 2 : 0 };
  const level = stormLevel.kind === 'level' && stormLevel.level ? stormLevel.level : null, windChecks = windChecksRead(build);

  const ids: HazardId[] = [], add = (id: HazardId) => { if (!ids.includes(id)) ids.push(id); }, hazard = status === 'hazard';
  // Storm first, then the factor the writer ranked first, then any further wind hazard.
  if (level !== null || (hazard && factor === 'storm')) add('storm');
  if (hazard && factor === 'storm-nearby') add(factor);
  if (flags & STAR_FLAG_STORM && !(hazard && STORMY.has(factor))) add('storm-ring');
  if (hazard && FACTOR_HAZARDS.has(factor)) add(factor as HazardId);
  if (windChecks) for (const [bit, id] of WIND_FLAGS) if (flags & bit) add(id);
  const hazards = ids.map((id): Hazard => id === 'storm' ? { id, level } : { id });

  const gust = value(frame, 'wind-gust-10m'), rain = value(frame, 'precip-rate'), cape = value(frame, 'cape-jkg');
  const missing: MissingCheck[] = [];
  if (status !== 'unavailable' && !decoded) missing.push('reason');
  if (gust.state === 'missing') missing.push('gust');
  if (rain.state === 'missing') missing.push('rain');
  if (cape.state === 'missing') missing.push('cape');
  if (stormLevel.kind === 'unknown') missing.push('storm');
  if (windChecks && flags & FLAG_WIND_PROFILE_MISSING) missing.push('wind-profile');

  const support = build?.manifest.descriptors.layers['wind-gust-10m']?.timeSupport === 'interval-maximum' ? 'interval-max' : 'instant';
  return {
    status, stars, limit, hazards,
    advisories: [...(flags & STAR_FLAG_UNSTABLE ? ['unstable' as const] : []), ...(factor === 'storms' ? ['storm-risk' as const] : []), ...(flags & STAR_FLAG_WET ? ['wet' as const] : [])],
    missing, windChecks: windChecks ? 'read' : 'unknown',
    gust: gust.state === 'value' ? { state: 'value', kmh: gust.value * 3.6, support } : gust,
    rain: rain.state === 'value' ? { state: 'value', mmPerHour: rain.value } : rain,
    stormLevel,
    source: build && { modelId: build.manifest.model, buildId: build.manifest.buildId, frame: frame.id ?? null, footprint }
  };
}

/** The map's bolt at the point (`PRECIP_STORM` or `PRECIP_LIGHTNING`), or null. */
export const boltLevel = (assessment: Pick<HourAssessment, 'hazards'>): 2 | 3 | null => {
  const storm = assessment.hazards.find(hazard => hazard.id === 'storm');
  return storm?.id === 'storm' ? storm.level : null;
};
