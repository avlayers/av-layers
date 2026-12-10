import { ALOFT_M, launchOff } from './launch-fit';
import type { RidgeFace, RidgeTerrain } from './ridge-terrain';
import type { Site } from './site-catalog';

/** One model level: height m MSL, pressure where the model has it, temperature, dew point and wind (m/s toward +x east, +y north). */
export interface RidgeLevel {
  readonly heightM: number;
  readonly pressureHpa: number | null;
  readonly temperatureC: number | null;
  readonly dewPointC: number | null;
  readonly uMps: number | null;
  readonly vMps: number | null;
}

/** An hour at a ridge: the model's profile and the facts the star rating already holds. */
export interface RidgeHour {
  readonly modelTerrainM: number;
  /** The 10 m wind, from `fromDeg`. */
  readonly wind10m: { readonly mps: number; readonly fromDeg: number };
  /** Ascending in height. */
  readonly levels: readonly RidgeLevel[];
  /** The launch gust as launch fit reads it (km/h); null while unread. */
  readonly gustKmh: number | null;
  /** Shown stars; null without a rating. */
  readonly stars: number | null;
  readonly night: boolean;
  /** Rain or storm hazard. */
  readonly wet: boolean;
  readonly lowCloudPct: number | null;
  /** Cloud base (effective cloud limit or LCL), m MSL. */
  readonly cloudBaseM: number | null;
}

/** The first test an hour fails, in the order `ridgeLift` runs them. */
type RidgeReason = 'night' | 'off' | 'wet' | 'cloud' | 'dir' | 'weak' | 'strong' | 'rough' | 'gust';
export interface RidgeVerdict {
  readonly soarable: boolean;
  /** Wind onto the face at crest height (km/h); the face it reads. */
  readonly onSlopeKmh: number;
  readonly faceDeg: number;
  readonly reason: RidgeReason | null;
  /** An inversion just above the crest lowered the maximum. */
  readonly compressed: boolean;
}

/** Free-stream wind at crest height (km/h), plan v2 §2: provisional until the hindcast calibrates them. */
const MIN_KMH = 13, LOW_RIDGE_KMH = 3, LOW_RIDGE_M = 60, MAX_KMH = 24, COMPRESSED = 0.8;
const ROUGH_KMH = 20, ROUGH_STARS = 2, GUST_KMH = 30;
const CREST_DEG = 40, BAND_DEG = 60, BAND_MIN_M = 300, CLOUD_MIN_M = 150, BASE_ABOVE_M = 100, LOW_CLOUD_PCT = 60;
const INVERSION_K = 2, SPREAD_K = 1, COAST_SPREAD_K = 2;
const KMH = 3.6, RAD = Math.PI / 180, SIN_25 = Math.sin(25 * RAD);

const angle = (a: number, b: number) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
const fromDeg = (u: number, v: number) => (Math.atan2(-u, -v) / RAD + 360) % 360;
const lerp = (a: number, b: number, f: number) => a + (b - a) * f;

/**
 * Whether paragliders can soar `terrain`'s face this hour on model wind at crest height, or the first test that fails;
 * null where the profile stops below the lift band. `site` gives launch fit's sectors (none for a saved point).
 */
export function ridgeLift(terrain: RidgeTerrain, site: Pick<Site, 'wind' | 'windEstimated'>, hour: RidgeHour): RidgeVerdict | null {
  const wind = windProfile(hour), { zc } = terrain, crestM = Math.max(zc, hour.modelTerrainM + 10), crest = windAt(wind, crestM);
  if (!crest) return null;
  const crestFrom = fromDeg(crest.u, crest.v);
  const face = terrain.faces.reduce((a, b) => angle(crestFrom, b.alphaDeg) < angle(crestFrom, a.alphaDeg) ? b : a);
  const topM = zc + Math.max(2 * face.reliefM, BAND_MIN_M), band = [crestM, ...wind.filter(p => p.z > crestM && p.z < topM).map(p => p.z), topM].map(z => windAt(wind, z));
  if (band.some(p => !p)) return null;
  const crestKmh = Math.hypot(crest.u, crest.v) * KMH, delta = angle(crestFrom, face.alphaDeg), onSlopeKmh = Math.max(0, crestKmh * Math.cos(delta * RAD));
  const compressed = inversionAbove(hour, zc, face.reliefM);
  const verdict = (reason: RidgeReason | null): RidgeVerdict => ({ soarable: !reason, onSlopeKmh, faceDeg: face.alphaDeg, reason, compressed });
  if (hour.night) return verdict('night');
  const aloft = windAt(wind, hour.modelTerrainM + ALOFT_M);
  if (launchOff(site, hour.wind10m, aloft && { mps: Math.hypot(aloft.u, aloft.v), fromDeg: fromDeg(aloft.u, aloft.v) }, hour.gustKmh)) return verdict('off');
  if (hour.wet) return verdict('wet');
  if (clouded(hour, terrain, face)) return verdict('cloud');
  if (delta > CREST_DEG || band.some(p => angle(fromDeg(p!.u, p!.v), face.alphaDeg) > BAND_DEG)) return verdict('dir');
  const minKmh = MIN_KMH * Math.min(1.4, Math.max(0.8, SIN_25 / Math.sin(face.thetaDeg * RAD))) + (face.reliefM < LOW_RIDGE_M ? LOW_RIDGE_KMH : 0);
  if (onSlopeKmh < minKmh) return verdict('weak');
  if (band.some(p => Math.hypot(p!.u, p!.v) * KMH >= MAX_KMH * (compressed ? COMPRESSED : 1))) return verdict('strong');
  if (hour.stars !== null && hour.stars >= ROUGH_STARS && onSlopeKmh >= ROUGH_KMH) return verdict('rough');
  if (hour.gustKmh !== null && hour.gustKmh >= GUST_KMH) return verdict('gust');
  return verdict(null);
}

/** Wind anchors from the 10 m wind up through the levels above it. */
function windProfile(hour: RidgeHour): { z: number; u: number; v: number }[] {
  const anchor = hour.modelTerrainM + 10, s = hour.wind10m.mps, d = hour.wind10m.fromDeg * RAD;
  const out = [{ z: anchor, u: -s * Math.sin(d), v: -s * Math.cos(d) }];
  for (const level of hour.levels) if (level.heightM > anchor && level.uMps !== null && level.vMps !== null) out.push({ z: level.heightM, u: level.uMps, v: level.vMps });
  return out;
}

/** Linear u/v at `z` between anchors; null outside them. */
function windAt(wind: readonly { z: number; u: number; v: number }[], z: number): { u: number; v: number } | null {
  for (let i = 0; i < wind.length; i++) {
    const hi = wind[i]!;
    if (hi.z < z) continue;
    if (hi.z === z) return hi;
    const lo = wind[i - 1];
    if (!lo) return null;
    const f = (z - lo.z) / (hi.z - lo.z);
    return { u: lerp(lo.u, hi.u, f), v: lerp(lo.v, hi.v, f) };
  }
  return null;
}

/** Saturated air from the ground to the crest band's top, or a low cloud deck with its base under 100 m above the crest. */
function clouded(hour: RidgeHour, terrain: RidgeTerrain, face: RidgeFace): boolean {
  const topM = terrain.zc + Math.max(face.reliefM, CLOUD_MIN_M), spread = terrain.coast ? COAST_SPREAD_K : SPREAD_K;
  if (hour.levels.some(l => l.heightM <= topM && l.temperatureC !== null && l.dewPointC !== null && l.temperatureC - l.dewPointC <= spread)) return true;
  return hour.lowCloudPct !== null && hour.lowCloudPct >= LOW_CLOUD_PCT && (hour.cloudBaseM === null || hour.cloudBaseM < terrain.zc + BASE_ABOVE_M);
}

/** Potential temperature rising 2 K within one relief above the crest (pressure from the standard atmosphere where the model has none). */
function inversionAbove(hour: RidgeHour, zc: number, reliefM: number): boolean {
  const levels = hour.levels.filter(l => l.temperatureC !== null);
  const at = (z: number): number | null => {
    const i = levels.findIndex(l => l.heightM >= z);
    if (i < 0 || i === 0 && levels[0]!.heightM > z) return null;
    const hi = levels[i]!, lo = levels[Math.max(0, i - 1)]!, f = hi.heightM === lo.heightM ? 0 : (z - lo.heightM) / (hi.heightM - lo.heightM);
    const pressure = (l: RidgeLevel) => l.pressureHpa ?? 1013.25 * (1 - 2.25577e-5 * l.heightM) ** 5.25588;
    const t = lerp(lo.temperatureC!, hi.temperatureC!, f) + 273.15, p = lerp(pressure(lo), pressure(hi), f);
    return t * (1000 / p) ** 0.2857;
  };
  const thetas = [zc, ...levels.map(l => l.heightM).filter(z => z > zc && z < zc + reliefM), zc + reliefM].map(at).filter(t => t !== null);
  let lowest = Infinity;
  for (const theta of thetas) { if (theta - lowest >= INVERSION_K) return true; lowest = Math.min(lowest, theta); }
  return false;
}
