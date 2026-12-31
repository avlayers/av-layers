import { KPH_PER_MPS } from '@av/contracts/units';
import { PRECIP_DRY_LIGHTNING, PRECIP_LIGHTNING, PRECIP_STORM } from '@av/contracts/wind-data';
import type { LayerId } from '@av/contracts/layers';
import { decodeStarReason, shownStars, STAR_GUST_ANCHORS, STAR_RATING_PARAMETERS, STAR_CHECK_BOUNDARY_INCOMPLETE, STAR_CHECK_GUSTS, STAR_CHECK_HAZARD_INPUT_MISSING, STAR_CHECK_LOW_CLOUD, STAR_CHECK_WIND_ALOFT, STAR_CHECK_WIND_LOW, STAR_CHECK_WIND_PROFILE_MISSING, STAR_FLAG_STORM, STAR_FLAG_UNSTABLE, STAR_FLAG_WET,
  type StarFactor } from '@av/soaring';
import type { FrameSample, PinnedBuild } from './client-types.ts';

// One hour at one point as every view judges it: `assessHour` reads the star cell, its reason code, the storm level and
// the raw gust, rain and CAPE once; the card, day strip, launch marks, route, readout, Meteogram and Windgram each
// project the same record.

/** A hazard to fly in; `storm-ring` is a storm within the star rating's ring of a rated cell. */
export type Hazard = { readonly id: 'storm'; readonly level: 1 | 2 | 3 | null }
  | { readonly id: 'storm-nearby' | 'storm-ring' | 'showers' | 'rain' | 'gusts' | 'wind-low' | 'wind-aloft' };
export type HazardId = Hazard['id'];
/** What a view may show that never makes a launch red: unstable air, a storm-risk cap, rain under the hazard threshold. */
export type Advisory = 'unstable' | 'storm-risk' | 'wet';
/** Sub-hazard wind or gust warning: launch-off gusts (`>= 36 km/h`), wind star caps (`<= 1★`), or softened gale checks. */
export type CautionId = 'gusts' | 'wind-low' | 'wind-aloft';
/**
 * A check the hour could not make: `reason` a rated or hazard hour whose reason code is not in the frame, unreadable or names a
 * factor this client does not know, `wind-profile` (star method v8) null band winds.
 */
export type MissingCheck = 'gust' | 'rain' | 'cape' | 'storm' | 'reason' | 'wind-profile';
/** A raw layer the frame did not ask for, asked for without a value, or its value. */
type Reading<T> = { readonly state: 'unread' } | { readonly state: 'missing' } | ({ readonly state: 'value' } & T);
/** The cell's storm level: none on a build without the layer, unknown where the build could not decide. */
type StormLevel = { readonly kind: 'absent' } | { readonly kind: 'unknown' } | { readonly kind: 'level'; readonly level: 0 | 1 | 2 | 3 };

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
  /** Sub-hazard wind or gust warnings (including sub-hazard gusts or softened wind accompanying another hazard), limiting factor first. */
  readonly cautions?: readonly CautionId[];
  readonly advisories: readonly Advisory[];
  readonly missing: readonly MissingCheck[];
  /** `read`: the reason holds every wind hazard and the wind-profile check (star method v8); `unknown` before, where it names the first wind hazard only. */
  readonly windChecks: 'read' | 'unknown';
  /** Corroborated low-cloud deck (bit 12 on star method v13+, decoupled from cap in v15+, else `factor === 'low-cloud'`). */
  readonly lowCloud: boolean;
  /** True when the 15 km hazard neighbourhood clipped a grid edge or missing donor (bit 13 on star method v15+). */
  readonly boundaryIncomplete: boolean;
  /** Whether star-rating-reason certifies CAPE/gust/rain completeness (bit 14 on star method v15+): `'read'` when all present, `'missing'` when any was null, `'unknown'` on pre-v15 or unread reason. */
  readonly hazardInputs: 'read' | 'missing' | 'unknown';
  readonly gust: Reading<{ readonly kmh: number }>;
  readonly rain: Reading<{ readonly mmPerHour: number }>;
  readonly cape: Reading<{ readonly jkg: number }>;
  readonly stormLevel: StormLevel;
}

/**
 * The first star method whose reason code holds bits 8-11 (W2's writer): every wind hazard the column met (8 low-level
 * wind, 9 gusts, 10 wind aloft) and a missing wind profile (11). Bit 12 (`STAR_CHECK_LOW_CLOUD`) starts at v13.
 * Read through `decodeStarReason(code).checks`.
 */
const WIND_CHECKS_STAR_METHOD_VERSION = 8, LOW_CLOUD_CHECK_STAR_METHOD_VERSION = 13, V15_CHECKS_STAR_METHOD_VERSION = 15;
// The v19 split between gust cautions and hard hazards is documented in docs/research/wind-hazard-replay.md.
const GUST_CAUTION_VERSION = 19, LEGACY_GUST_HAZARD_KMH = 44;
const WIND_CHECKS: readonly (readonly [number, CautionId])[] = [[STAR_CHECK_WIND_LOW, 'wind-low'], [STAR_CHECK_GUSTS, 'gusts'], [STAR_CHECK_WIND_ALOFT, 'wind-aloft']];
const CAUTION_FACTORS: ReadonlySet<StarFactor | null> = new Set<CautionId>(['gusts', 'wind-low', 'wind-aloft']);
export const GUST_CAUTION_KMH = STAR_GUST_ANCHORS[2][0];
/** The star method's version from its id (`nativeMethodId('star-rating')`); 0 for an id of any other shape, so the bits stay unread. */
const starMethodVersion = (methodId: string | undefined): number => Number(/^native-star-rating(?:-model-levels)?-v(\d+)$/.exec(methodId ?? '')?.[1] ?? 0);

/** A hazard factor whose cell is the storm, so the storm flag names no further ring. */
export const RING_SUPPRESSING_FACTORS: ReadonlySet<StarFactor | null> = new Set(['storm', 'storms', 'storm-nearby', 'showers']);
/** A storm factor the cell's storm level, at 2 or more, names more exactly ("Storm, model lightning"). */
export const STORM_WORD_FACTORS: ReadonlySet<StarFactor | null> = new Set(['storm', 'storms', 'storm-nearby']);
/** Factors that name a hazard of their own. */
const FACTOR_HAZARDS: ReadonlySet<StarFactor | null> = new Set(['storm-nearby', 'showers', 'rain', 'gusts', 'wind-low', 'wind-aloft']);

type Frame = Pick<FrameSample, 'layers'>;

const UNREAD = { state: 'unread' } as const, MISSING = { state: 'missing' } as const;
const ABSENT: StormLevel = { kind: 'absent' }, UNKNOWN: StormLevel = { kind: 'unknown' };
const LEVELS = { 0: { kind: 'level', level: 0 }, 1: { kind: 'level', level: 1 }, 2: { kind: 'level', level: 2 }, 3: { kind: 'level', level: 3 } } as const;
/** The layer's value; null where asked for without one, undefined where not asked for. */
const read = (frame: Frame, layer: LayerId): number | null | undefined => {
  const cell = frame.layers[layer];
  return !cell ? undefined : cell.status === 'valid' && cell.value !== null ? cell.value : null;
};

/** What the build says once: which check bits its reasons carry and its published gust hazard cutoff. */
type BuildFacts = { readonly windChecks: boolean; readonly lowCloudCheck: boolean; readonly v15Checks: boolean; readonly v19Cautions: boolean; readonly gustHazardKmh: number };
const NO_BUILD: BuildFacts = { windChecks: false, lowCloudCheck: false, v15Checks: false, v19Cautions: false, gustHazardKmh: STAR_RATING_PARAMETERS.gustHazardKmh };
const facts = new WeakMap<PinnedBuild, BuildFacts>();
function buildFacts(build: PinnedBuild | null): BuildFacts {
  if (!build) return NO_BUILD;
  let known = facts.get(build);
  if (!known) {
    const methodId = build.manifest.descriptors?.layers?.['star-rating']?.methodId;
    const version = starMethodVersion(methodId);
    const paramGust = methodId ? build.manifest.descriptors?.methods?.[methodId]?.parameters?.gustHazardKmh : undefined;
    const gustHazardKmh = typeof paramGust === 'number' && Number.isFinite(paramGust) ? paramGust
      : version > 0 && version < GUST_CAUTION_VERSION ? LEGACY_GUST_HAZARD_KMH : STAR_RATING_PARAMETERS.gustHazardKmh;
    known = {
      windChecks: version >= WIND_CHECKS_STAR_METHOD_VERSION,
      lowCloudCheck: version >= LOW_CLOUD_CHECK_STAR_METHOD_VERSION,
      v15Checks: version >= V15_CHECKS_STAR_METHOD_VERSION,
      v19Cautions: version >= GUST_CAUTION_VERSION,
      gustHazardKmh
    };
    facts.set(build, known);
  }
  return known;
}

/** Published raw launch-gust hard-hazard threshold (km/h) for `build` (`44` on pre-v19 builds, `50` on v19+). */
export const buildGustHazardKmh = (build: PinnedBuild | null): number => buildFacts(build).gustHazardKmh;

// Stars use the nearest donor. A bilinear gust or rain reading can cross a threshold between donors.
function rating(frame: Frame, gustHazardKmh: number) {
  const cell = frame.layers['star-rating'], gust = read(frame, 'wind-gust-10m'), rain = read(frame, 'precip-rate');
  const gusts = gust != null && gust * KPH_PER_MPS >= gustHazardKmh;
  const raining = rain != null && rain >= STAR_RATING_PARAMETERS.rainHazardMmPerHour;
  const hazard = cell?.status === 'hazard', raw = cell?.status === 'valid' ? cell.value : null;
  const stars = raw !== null && !gusts && !raining ? shownStars(raw) : null;
  const status = hazard || gusts || raining ? 'hazard' : stars !== null ? 'valid' : 'unavailable';
  return { status, stars, raw, hazard, rated: hazard || raw !== null, gust, rain, gusts, raining } as const;
}

/** The hour's star status and shown stars alone, for status-only views (day strip, Clock, outlook). */
export function hourStars(frame: Frame, build: PinnedBuild | null = null): Pick<HourAssessment, 'status' | 'stars'> {
  const { status, stars } = rating(frame, buildFacts(build).gustHazardKmh);
  return { status, stars };
}

/**
 * The hour at `frame`, read from `build` (null without one: wind checks unknown). An unrated hour has no
 * reason; the storm flag on a rated cell, or on a hazard cell that is not itself a storm or showers, is a `storm-ring`.
 */
export function assessHour(frame: Frame, build: PinnedBuild | null): HourAssessment {
  const { windChecks, lowCloudCheck, v15Checks, v19Cautions, gustHazardKmh } = buildFacts(build);
  const { status, stars, raw, hazard, rated, gust, rain, gusts, raining } = rating(frame, gustHazardKmh);
  const reason = rated ? read(frame, 'star-rating-reason') : null;
  const decoded = reason == null ? null : decodeStarReason(reason);
  const factor = decoded?.factor ?? null, flags = decoded?.flags ?? 0, checks = windChecks ? decoded?.checks ?? 0 : 0;
  const limit = hazard && factor ? factor : gusts ? 'gusts' : raining ? 'rain' : stars === 5 ? null : factor;
  const lowCloud = lowCloudCheck ? (checks & STAR_CHECK_LOW_CLOUD) !== 0 : factor === 'low-cloud';
  const boundaryIncomplete = v15Checks && (checks & STAR_CHECK_BOUNDARY_INCOMPLETE) !== 0;
  const hazardInputs: HourAssessment['hazardInputs'] = !v15Checks || decoded === null ? 'unknown'
    : (checks & STAR_CHECK_HAZARD_INPUT_MISSING) !== 0 ? 'missing' : 'read';
  const storm = read(frame, 'storm-level');
  const bolt = storm == null ? 0 : storm >= PRECIP_LIGHTNING ? 3 : storm >= PRECIP_STORM ? 2 : storm >= PRECIP_DRY_LIGHTNING ? 1 : 0, level = bolt || null;
  const stormLevel = storm === undefined ? ABSENT : storm === null ? UNKNOWN : LEVELS[bolt];

  const ids: HazardId[] = [], add = (id: HazardId) => { if (!ids.includes(id)) ids.push(id); };
  const cautions: CautionId[] = [], addCaution = (id: CautionId) => { if (!cautions.includes(id)) cautions.push(id); };
  // Storm first, then the factor the writer ranked first, then any further hard wind hazard.
  if (level !== null || (hazard && factor === 'storm')) add('storm');
  if (hazard && factor === 'storm-nearby') add(factor);
  if (flags & STAR_FLAG_STORM && !(hazard && RING_SUPPRESSING_FACTORS.has(factor))) add('storm-ring');
  if (hazard && FACTOR_HAZARDS.has(factor)) add(factor as HazardId);
  if (status === 'hazard') {
    if (hazard || !v19Cautions) {
      for (const [bit, id] of WIND_CHECKS) if (checks & bit) add(id);
      if (gusts) add('gusts');
      if (raining) add('rain');
    } else {
      if (gusts) add('gusts');
      if (raining) add('rain');
      if (CAUTION_FACTORS.has(factor) && raw !== null && shownStars(raw) <= 1 && !ids.includes(factor as HazardId)) {
        addCaution(factor as CautionId);
      }
      for (const [bit, id] of WIND_CHECKS) {
        if (!(checks & bit)) continue;
        if ((checks & STAR_CHECK_WIND_PROFILE_MISSING) && id !== 'gusts') add(id);
        else if (!ids.includes(id)) addCaution(id);
      }
    }
    if (v19Cautions && gust != null && gust * KPH_PER_MPS >= GUST_CAUTION_KMH && !ids.includes('gusts')) addCaution('gusts');
  } else if (status === 'valid') {
    if (CAUTION_FACTORS.has(limit) && stars !== null && stars <= 1) addCaution(limit as CautionId);
    for (const [bit, id] of WIND_CHECKS) if (checks & bit) addCaution(id);
    if (gust != null && gust * KPH_PER_MPS >= GUST_CAUTION_KMH) addCaution('gusts');
  }
  const hazards = ids.map((id): Hazard => id === 'storm' ? { id, level } : { id });

  const cape = read(frame, 'cape-jkg');
  const missing: MissingCheck[] = [];
  if (rated && factor === null) missing.push('reason');
  if (gust === null) missing.push('gust');
  if (rain === null) missing.push('rain');
  if (cape === null) missing.push('cape');
  if (storm === null) missing.push('storm');
  if (checks & STAR_CHECK_WIND_PROFILE_MISSING) missing.push('wind-profile');

  const advisories: Advisory[] = [];
  if (flags & STAR_FLAG_UNSTABLE) advisories.push('unstable');
  if (factor === 'storms') advisories.push('storm-risk');
  if (flags & STAR_FLAG_WET) advisories.push('wet');
  return {
    status, stars, factor, limit, hazards, cautions, advisories, missing, windChecks: windChecks ? 'read' : 'unknown', lowCloud, boundaryIncomplete, hazardInputs,
    gust: gust === undefined ? UNREAD : gust === null ? MISSING : { state: 'value', kmh: gust * KPH_PER_MPS },
    rain: rain === undefined ? UNREAD : rain === null ? MISSING : { state: 'value', mmPerHour: rain },
    cape: cape === undefined ? UNREAD : cape === null ? MISSING : { state: 'value', jkg: cape },
    stormLevel
  };
}

/** The map's bolt at the point (`PRECIP_DRY_LIGHTNING`, `PRECIP_STORM` or `PRECIP_LIGHTNING`), or null. */
export const boltLevel = (assessment: Pick<HourAssessment, 'hazards'>): 1 | 2 | 3 | null => {
  const storm = assessment.hazards.find(hazard => hazard.id === 'storm');
  return storm?.id === 'storm' ? storm.level : null;
};

/** A route may drop a trailing warning after its interval ends. The snapshot still needs every check. */
export function completeHourChecks(a: HourAssessment): boolean {
  const certified = a.hazardInputs === 'read';
  const rawOk = a.hazardInputs !== 'missing'
    && (a.gust.state === 'value' || (certified && a.gust.state === 'unread'))
    && (a.rain.state === 'value' || (certified && a.rain.state === 'unread'))
    && (a.cape.state === 'value' || (certified && a.cape.state === 'unread'));
  return a.status !== 'unavailable' && a.factor !== null && a.factor !== 'hazard-data-missing' && !a.missing.length &&
    a.windChecks === 'read' && rawOk && a.stormLevel.kind === 'level';
}

/** A verified clear hour includes every weather check, even at night and at zero stars. */
export function checkedHour(a: HourAssessment): 'warning' | 'clear' | 'unknown' {
  if (a.status === 'hazard' || a.hazards.length) return 'warning';
  return completeHourChecks(a) ? 'clear' : 'unknown';
}
