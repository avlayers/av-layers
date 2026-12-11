import { WIND_HEIGHTS } from '@av/contracts/wind-data';
import { launchOff } from './launch-fit';
import type { Site } from './site-catalog';
import type { RidgeFace, RidgeTerrain } from './ridge-terrain';

/** A wind as the map holds it: speed and the bearing it blows from. */
interface Wind { readonly mps: number; readonly fromDeg: number }

/** Map heights (m above model ground) the rule reads: `WIND_HEIGHTS` up to 1 km, the top of any lift band in scope. */
export const RIDGE_HEIGHTS = WIND_HEIGHTS.filter(height => height <= 1000);

/** An hour at a ridge, from what the map and the launch hazard read already hold for it. */
export interface RidgeHour {
  /** Model ground (m MSL); null where the build has none, and then the crest is taken 20 m above it. */
  readonly modelTerrainM: number | null;
  /** The 10 m wind. */
  readonly ground: Wind;
  /** Wind at each of `RIDGE_HEIGHTS`, null where unknown. */
  readonly aloft: readonly (Wind | null)[];
  /** The launch gust as launch fit reads it (km/h, less an interval maximum's excess); null while unread. */
  readonly gustKmh: number | null;
  /** Shown stars; null without a rating. */
  readonly stars: number | null;
  readonly night: boolean;
  /** Rain or storm hazard, as the launch hazard reads it. */
  readonly wet: boolean;
  /** 2 m temperature less dew point (K); null where unknown. */
  readonly spreadK: number | null;
  readonly lowCloudPct: number | null;
  /** Surface LCL, m MSL; null where unknown. */
  readonly cloudBaseM: number | null;
  /** Boundary-layer top (m above model ground); null where the build has none, which skips the compression check. */
  readonly pblAglM: number | null;
}

/** The first test an hour fails, in the order `ridgeLift` runs them. */
type RidgeReason = 'night' | 'wet' | 'cloud' | 'dir' | 'weak' | 'strong' | 'rough' | 'gust';
export interface RidgeVerdict {
  readonly soarable: boolean;
  /** Wind onto the face at crest height (km/h); the face it reads. */
  readonly onSlopeKmh: number;
  readonly faceDeg: number;
  readonly reason: RidgeReason | null;
  /** The boundary-layer top sits within one relief above the crest, which lowered the maximum. */
  readonly compressed: boolean;
}

/** Free-stream wind at crest height (km/h): the least to stay up on a 25° face and the most anywhere in the band. */
export interface RidgeTuning { readonly minKmh: number; readonly maxKmh: number; readonly crestDeg: number; readonly bandDeg: number; readonly lowCloudPct: number }
/** Tuned on the 2024-25 station season (plan c2-ridge-plan-v5 §4.4). @internal */
export const RIDGE_TUNING: RidgeTuning = { minKmh: 10, maxKmh: 26, crestDeg: 40, bandDeg: 75, lowCloudPct: 60 };
const LOW_RIDGE_KMH = 3, LOW_RIDGE_M = 60, COMPRESSED = 0.8;
const ROUGH_KMH = 20, ROUGH_STARS = 2, GUST_KMH = 30;
const BAND_MIN_M = 300, BASE_ABOVE_M = 100;
const SPREAD_K = 1, COAST_SPREAD_K = 2;
/** The crest's height above model ground is clamped to this range; the 10 m wind is the lowest anchor. */
const CREST_MIN_AGL = 20, CREST_MAX_AGL = 500, GROUND_AGL = 10;
const KMH = 3.6, RAD = Math.PI / 180, SIN_25 = Math.sin(25 * RAD);

const angle = (a: number, b: number) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
const uv = ({ mps, fromDeg }: Wind) => ({ u: -mps * Math.sin(fromDeg * RAD), v: -mps * Math.cos(fromDeg * RAD) });
const fromDeg = (u: number, v: number) => (Math.atan2(-u, -v) / RAD + 360) % 360;

/**
 * A soarable hour: the ridge rule passes, launch fit's gust and wind aloft are read, and launch fit does not call it off.
 * The rule's own face test (±40° at the crest, ±60° through the band) stands in for the catalogue's 45° sectors.
 */
export function soarable(site: Pick<Site, 'wind' | 'windEstimated'>, hour: Pick<RidgeHour, 'ground' | 'gustKmh'>, aloft: Wind | null, verdict: RidgeVerdict | null): boolean {
  return !!verdict?.soarable && !!aloft && hour.gustKmh !== null && !launchOff(site, hour.ground, aloft, hour.gustKmh);
}

/**
 * Whether paragliders can soar `terrain`'s face this hour on model wind at crest height, or the first test that fails;
 * null where the map lacks a wind the lift band needs.
 */
export function ridgeLift(terrain: RidgeTerrain, hour: RidgeHour, tuning = RIDGE_TUNING): RidgeVerdict | null {
  const profile = [{ z: GROUND_AGL, ...uv(hour.ground) }];
  RIDGE_HEIGHTS.forEach((z, i) => { const wind = hour.aloft[i]; if (wind) profile.push({ z, ...uv(wind) }); });
  const { zc } = terrain, crestAgl = hour.modelTerrainM === null ? CREST_MIN_AGL : Math.min(CREST_MAX_AGL, Math.max(CREST_MIN_AGL, zc - hour.modelTerrainM));
  const crest = windAt(profile, crestAgl);
  if (!crest) return null;
  const crestFrom = fromDeg(crest.u, crest.v);
  const face = terrain.faces.reduce((a, b) => angle(crestFrom, b.alphaDeg) < angle(crestFrom, a.alphaDeg) ? b : a);
  const topAgl = crestAgl + Math.max(2 * face.reliefM, BAND_MIN_M);
  const band = [crestAgl, ...profile.filter(p => p.z > crestAgl && p.z < topAgl).map(p => p.z), topAgl].map(z => windAt(profile, z));
  if (band.some(p => !p)) return null;
  const crestKmh = Math.hypot(crest.u, crest.v) * KMH, delta = angle(crestFrom, face.alphaDeg), onSlopeKmh = Math.max(0, crestKmh * Math.cos(delta * RAD));
  const compressed = hour.pblAglM !== null && hour.pblAglM >= crestAgl && hour.pblAglM <= crestAgl + face.reliefM;
  const verdict = (reason: RidgeReason | null): RidgeVerdict => ({ soarable: !reason, onSlopeKmh, faceDeg: face.alphaDeg, reason, compressed });
  if (hour.night) return verdict('night');
  if (hour.wet) return verdict('wet');
  if (clouded(hour, terrain, tuning.lowCloudPct)) return verdict('cloud');
  if (delta > tuning.crestDeg || band.some(p => angle(fromDeg(p!.u, p!.v), face.alphaDeg) > tuning.bandDeg)) return verdict('dir');
  if (onSlopeKmh < minKmh(face, tuning.minKmh)) return verdict('weak');
  if (band.some(p => Math.hypot(p!.u, p!.v) * KMH >= tuning.maxKmh * (compressed ? COMPRESSED : 1))) return verdict('strong');
  if (hour.stars !== null && hour.stars >= ROUGH_STARS && onSlopeKmh >= ROUGH_KMH) return verdict('rough');
  if (hour.gustKmh !== null && hour.gustKmh >= GUST_KMH) return verdict('gust');
  return verdict(null);
}

/** The least on-slope wind to stay up: more on a gentle face, less on a steep one, and more on a low ridge. */
const minKmh = (face: RidgeFace, base: number) => base * Math.min(1.4, Math.max(0.8, SIN_25 / Math.sin(face.thetaDeg * RAD))) + (face.reliefM < LOW_RIDGE_M ? LOW_RIDGE_KMH : 0);

/** Linear u/v at `z` between anchors; null outside them. */
function windAt(profile: readonly { z: number; u: number; v: number }[], z: number): { u: number; v: number } | null {
  for (let i = 0; i < profile.length; i++) {
    const hi = profile[i]!;
    if (hi.z < z) continue;
    if (hi.z === z) return hi;
    const lo = profile[i - 1];
    if (!lo) return null;
    const f = (z - lo.z) / (hi.z - lo.z);
    return { u: lo.u + (hi.u - lo.u) * f, v: lo.v + (hi.v - lo.v) * f };
  }
  return null;
}

/** Saturated air at the ground, or a low cloud deck with its base under 100 m above the crest (unknown base counts). */
function clouded(hour: RidgeHour, terrain: RidgeTerrain, lowCloudPct: number): boolean {
  if (hour.spreadK !== null && hour.spreadK <= (terrain.coast ? COAST_SPREAD_K : SPREAD_K)) return true;
  return hour.lowCloudPct !== null && hour.lowCloudPct >= lowCloudPct && (hour.cloudBaseM === null || hour.cloudBaseM < terrain.zc + BASE_ABOVE_M);
}
