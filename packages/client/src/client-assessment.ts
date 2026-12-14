import { PRECIP_LIGHTNING, PRECIP_STORM } from '@av/contracts/wind-data';
import type { LayerId } from '@av/contracts/layers';
import { decodeStarReason, shownStars, STAR_FLAG_STORM, STAR_FLAG_UNSTABLE, STAR_FLAG_WET, type StarFactor } from '@av/soaring';
import type { FrameSample, PinnedBuild } from './client-types.ts';

// One hour at one point as every view judges it: `assessHour` reads the star cell, its reason code, the storm level and
// the raw gust, rain and CAPE once; the card, day strip, launch marks, route, readout, Meteogram and Windgram each
// project the same record.

/** A hazard to fly in; `storm-ring` is a storm within the star rating's ring of a rated cell. */
export type Hazard = { readonly id: 'storm'; readonly level: 2 | 3 | null }
  | { readonly id: 'storm-nearby' | 'storm-ring' | 'showers' | 'rain' | 'gusts' | 'wind-low' | 'wind-aloft' };
export type HazardId = Hazard['id'];
/** What a view may show that never makes a launch red: unstable air, a storm-risk cap, rain under the hazard threshold. */
export type Advisory = 'unstable' | 'storm-risk' | 'wet';
/**
 * A check the hour could not make: `reason` a rated hour whose reason code is not in the frame, unreadable or names a
 * factor this client does not know, `wind-profile` (star method v8) null band winds.
 */
export type MissingCheck = 'gust' | 'rain' | 'cape' | 'storm' | 'reason' | 'wind-profile';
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
  /**
   * The reason's factor as the writer wrote it, 5 stars included: what route, launch and Meteogram decide on. Null on an
   * unrated hour, or where the reason is unreadable or names a factor this client does not know (`missing: reason`).
   */
  readonly factor: StarFactor | null;
  /** For display: what caps the stars (`factor`, never on 5 stars), or the hazard's factor. */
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

/**
 * The first star method whose reason code holds bits 8-11 (W2's writer): every wind hazard the column met (8 low-level
 * wind, 9 gusts, 10 wind aloft) and a missing wind profile (11). They sit at flags 8, 16, 32 and 64 above the factor.
 */
const WIND_CHECKS_STAR_METHOD_VERSION = 8;
/** Star method v8 checks, read straight from reason code bits 8-11 (`(code >> 8) & 15`) whatever `decodeStarReason` masks. */
const CHECKS_SHIFT = 8;
const WIND_CHECKS: readonly (readonly [number, HazardId])[] = [[1, 'wind-low'], [2, 'gusts'], [4, 'wind-aloft']];
const CHECK_WIND_PROFILE_MISSING = 8;
/** The star method's version from its id (`nativeMethodId('star-rating')`); 0 for an id of any other shape, so the bits stay unread. */
const starMethodVersion = (methodId: string | undefined): number => Number(/^native-star-rating(?:-model-levels)?-v(\d+)$/.exec(methodId ?? '')?.[1] ?? 0);

/** A hazard factor whose cell is the storm, so the storm flag names no further ring. */
export const RING_SUPPRESSING_FACTORS: ReadonlySet<StarFactor | null> = new Set(['storm', 'storms', 'storm-nearby', 'showers']);
/** A storm factor the cell's storm level, at 2 or more, names more exactly ("Storm, model lightning"). */
export const STORM_WORD_FACTORS: ReadonlySet<StarFactor | null> = new Set(['storm', 'storms', 'storm-nearby']);
/** Factors that name a hazard of their own. */
const FACTOR_HAZARDS: ReadonlySet<StarFactor | null> = new Set(['storm-nearby', 'showers', 'rain', 'gusts', 'wind-low', 'wind-aloft']);

type Frame = Pick<FrameSample, 'layers'> & Partial<Pick<FrameSample, 'id'>>;

const UNREAD = { state: 'unread' } as const, MISSING = { state: 'missing' } as const;
const ABSENT: StormLevel = { kind: 'absent' }, UNKNOWN: StormLevel = { kind: 'unknown' };
const LEVELS = { 0: { kind: 'level', level: 0 }, 2: { kind: 'level', level: 2 }, 3: { kind: 'level', level: 3 } } as const;
/** The layer's value; null where asked for without one, undefined where not asked for. */
const read = (frame: Frame, layer: LayerId): number | null | undefined => {
  const cell = frame.layers[layer];
  return !cell ? undefined : cell.status === 'valid' && cell.value !== null ? cell.value : null;
};

/** What the build says once: whether its reasons hold the wind checks, and the gust's time support. */
type BuildFacts = { readonly windChecks: boolean; readonly support: 'instant' | 'interval-max' };
const NO_BUILD: BuildFacts = { windChecks: false, support: 'instant' };
const facts = new WeakMap<PinnedBuild, BuildFacts>();
function buildFacts(build: PinnedBuild | null): BuildFacts {
  if (!build) return NO_BUILD;
  let known = facts.get(build);
  if (!known) {
    const layers = build.manifest.descriptors.layers;
    known = { windChecks: starMethodVersion(layers['star-rating']?.methodId) >= WIND_CHECKS_STAR_METHOD_VERSION,
      support: layers['wind-gust-10m']?.timeSupport === 'interval-maximum' ? 'interval-max' : 'instant' };
    facts.set(build, known);
  }
  return known;
}

/** The hour's star status and shown stars alone, for status-only views (day strip, rail, outlook). */
export function hourStars(frame: Pick<FrameSample, 'layers'>): Pick<HourAssessment, 'status' | 'stars'> {
  const cell = frame.layers['star-rating'];
  return cell?.status === 'hazard' ? { status: 'hazard', stars: null }
    : cell?.status === 'valid' && cell.value !== null ? { status: 'valid', stars: shownStars(cell.value) } : { status: 'unavailable', stars: null };
}

/**
 * The hour at `frame`, read from `build` (null without one: no source, wind checks unknown). An unrated hour has no
 * reason; the storm flag on a rated cell, or on a hazard cell that is not itself a storm or showers, is a `storm-ring`.
 */
export function assessHour(frame: Frame, build: PinnedBuild | null, footprint: Footprint = 'nearest-native'): HourAssessment {
  const { status, stars } = hourStars(frame), { windChecks, support } = buildFacts(build);
  const reason = status === 'unavailable' ? null : read(frame, 'star-rating-reason');
  const decoded = reason == null ? null : decodeStarReason(reason);
  const checks = windChecks && reason != null ? (reason >> CHECKS_SHIFT) & 15 : 0;
  const factor = decoded?.factor ?? null, flags = decoded?.flags ?? 0, limit = stars === 5 ? null : factor;
  const storm = read(frame, 'storm-level');
  const bolt = storm == null ? 0 : storm >= PRECIP_LIGHTNING ? 3 : storm >= PRECIP_STORM ? 2 : 0, level = bolt || null;
  const stormLevel = storm === undefined ? ABSENT : storm === null ? UNKNOWN : LEVELS[bolt];

  const ids: HazardId[] = [], add = (id: HazardId) => { if (!ids.includes(id)) ids.push(id); }, hazard = status === 'hazard';
  // Storm first, then the factor the writer ranked first, then any further wind hazard.
  if (level !== null || (hazard && factor === 'storm')) add('storm');
  if (hazard && factor === 'storm-nearby') add(factor);
  if (flags & STAR_FLAG_STORM && !(hazard && RING_SUPPRESSING_FACTORS.has(factor))) add('storm-ring');
  if (hazard && FACTOR_HAZARDS.has(factor)) add(factor as HazardId);
  for (const [bit, id] of WIND_CHECKS) if (checks & bit) add(id);
  const hazards = ids.map((id): Hazard => id === 'storm' ? { id, level } : { id });

  const gust = read(frame, 'wind-gust-10m'), rain = read(frame, 'precip-rate'), cape = read(frame, 'cape-jkg');
  const missing: MissingCheck[] = [];
  if (status !== 'unavailable' && factor === null) missing.push('reason');
  if (gust === null) missing.push('gust');
  if (rain === null) missing.push('rain');
  if (cape === null) missing.push('cape');
  if (storm === null) missing.push('storm');
  if (checks & CHECK_WIND_PROFILE_MISSING) missing.push('wind-profile');

  const advisories: Advisory[] = [];
  if (flags & STAR_FLAG_UNSTABLE) advisories.push('unstable');
  if (factor === 'storms') advisories.push('storm-risk');
  if (flags & STAR_FLAG_WET) advisories.push('wet');
  return {
    status, stars, factor, limit, hazards, advisories, missing, windChecks: windChecks ? 'read' : 'unknown',
    gust: gust === undefined ? UNREAD : gust === null ? MISSING : { state: 'value', kmh: gust * 3.6, support },
    rain: rain === undefined ? UNREAD : rain === null ? MISSING : { state: 'value', mmPerHour: rain },
    stormLevel,
    source: build && { modelId: build.manifest.model, buildId: build.manifest.buildId, frame: frame.id ?? null, footprint }
  };
}

/** The map's bolt at the point (`PRECIP_STORM` or `PRECIP_LIGHTNING`), or null. */
export const boltLevel = (assessment: Pick<HourAssessment, 'hazards'>): 2 | 3 | null => {
  const storm = assessment.hazards.find(hazard => hazard.id === 'storm');
  return storm?.id === 'storm' ? storm.level : null;
};
