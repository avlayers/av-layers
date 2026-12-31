/** Smooth 4D flight track kinematics following exact sawtooth climbs, glides, multi-altitude winds & crab, at the planner's ground speed. */
import { MathUtils } from 'three';
import { groundSpeedMps } from '@av/client/route/reading';
import { EQUATOR_M_PER_DEGREE } from '@av/contracts/geometry';
import { WEATHER_DISPLAY } from '@av/contracts/weather';
import type { Route3DData, Route3DSample, Route3DVerdict } from './contract.ts';

const { DEG2RAD: RAD, lerp: mix } = MathUtils;

interface TrackPoint {
  readonly elapsedS: number;
  readonly timeMs: number;
  readonly metres: number;
  readonly lat: number;
  readonly lon: number;
  readonly centerlineLat: number;
  readonly centerlineLon: number;
  readonly altM: number;
  readonly groundM: number;
  readonly headingDeg: number;
  readonly courseDeg: number;
  readonly rollDeg: number;
  readonly pitchDeg: number;
  readonly varioMps: number;
  /** Ground speed at the wing's airspeed in the wind flown, by the planner's wind triangle, m/s; null in a climb or without progress. */
  readonly wingMps: number | null;
  /** Forecast wind at the pilot's altitude, m/s; null where the forecast has none. */
  readonly windU: number | null;
  readonly windV: number | null;
  readonly phase: 'dwell' | 'thermal' | 'glide' | 'wave' | 'approach';
  readonly verdict: Route3DVerdict;
  readonly sample: Route3DSample;
}

export interface ThermalColumnSpec {
  readonly metres: number;
  readonly lat: number;
  readonly lon: number;
  readonly groundM: number;
  readonly topM: number | null;
  readonly climbMps: number | null;
}

export interface BuiltTrack {
  readonly points: readonly TrackPoint[];
  readonly thermals: readonly ThermalColumnSpec[];
  readonly totalDurationS: number;
  readonly totalMetres: number;
}

function bearingDeg(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const y = Math.sin((bLon - aLon) * RAD) * Math.cos(bLat * RAD);
  const x =
    Math.cos(aLat * RAD) * Math.sin(bLat * RAD) -
    Math.sin(aLat * RAD) * Math.cos(bLat * RAD) * Math.cos((bLon - aLon) * RAD);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/** Both known: blended. Else the nearer station's value, which may be null. */
function blend(a: number | null, b: number | null, t: number): number | null {
  if (a !== null && b !== null) return mix(a, b, t);
  return t < 0.5 ? a : b;
}

const STILL = [0, 0] as const;

function lerpAngleDeg(a: number, b: number, t: number): number {
  const d = ((b - a + 540) % 360) - 180;
  return (a + d * t + 360) % 360;
}

/** Rain draws above the apps' rain minimum (`WEATHER_DISPLAY.rainMinMmH`, as `isWet` in `@av/air`). */
export const isWet = (s: Route3DSample): boolean => s.precipRate !== null && s.precipRate > WEATHER_DISPLAY.rainMinMmH;
/** Lightning draws from the forecast storm level alone. */
export const hasLightning = (s: Route3DSample): boolean => (s.stormLevel ?? 0) >= 1;

/** Forecast wind at `altM`, m/s; null where the forecast has no winds aloft. */
export function sampleWindAtAltitude(s: Route3DSample, altM: number): readonly [number, number] | null {
  return s.windAtAlt?.(altM) ?? null;
}

/** Wind at the glider: aloft where the forecast has it, else the station's own; null for neither. */
const flownWind = (s: Route3DSample, altM: number): readonly [number, number] | null =>
  sampleWindAtAltitude(s, altM) ?? (s.windU !== null && s.windV !== null ? [s.windU, s.windV] : null);

/** The sample at `metres`: known values blend between stations, gaps stay null. */
export function interpolateSample(samples: readonly Route3DSample[], metres: number): Route3DSample {
  if (samples.length <= 1) return samples[0]!;
  if (metres <= samples[0]!.metres) return samples[0]!;
  const last = samples.at(-1)!;
  if (metres >= last.metres) return last;

  let lo = 0;
  let hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid]!.metres <= metres) lo = mid;
    else hi = mid;
  }
  const a = samples[lo]!;
  const b = samples[hi]!;
  const span = Math.max(1e-3, b.metres - a.metres);
  const t = Math.max(0, Math.min(1, (metres - a.metres) / span));

  const windAtAlt =
    a.windAtAlt || b.windAtAlt
      ? (altM: number): readonly [number, number] | null => {
          const wa = sampleWindAtAltitude(a, altM);
          const wb = sampleWindAtAltitude(b, altM);
          if (wa && wb) return [mix(wa[0], wb[0], t), mix(wa[1], wb[1], t)];
          return t < 0.5 ? wa : wb;
        }
      : null;

  return {
    lat: mix(a.lat, b.lat, t),
    lon: mix(a.lon, b.lon, t),
    metres,
    timeMs: mix(a.timeMs, b.timeMs, t),
    groundM: mix(a.groundM, b.groundM, t),
    altM: mix(a.altM, b.altM, t),
    speedMps: a.speedMps !== undefined && b.speedMps !== undefined ? mix(a.speedMps, b.speedMps, t) : (a.speedMps ?? b.speedMps),
    windAtAlt,
    topM: blend(a.topM, b.topM, t),
    lclM: blend(a.lclM, b.lclM, t),
    lowBaseM: blend(a.lowBaseM, b.lowBaseM, t),
    climbMps: blend(a.climbMps, b.climbMps, t),
    windU: blend(a.windU, b.windU, t),
    windV: blend(a.windV, b.windV, t),
    waveW: mix(a.waveW, b.waveW, t),
    groundWind: a.groundWind && b.groundWind ? [mix(a.groundWind[0], b.groundWind[0], t), mix(a.groundWind[1], b.groundWind[1], t)] : (t < 0.5 ? a : b).groundWind,
    gustMps: blend(a.gustMps ?? null, b.gustMps ?? null, t),
    cloudLow: blend(a.cloudLow, b.cloudLow, t),
    cloudMid: blend(a.cloudMid, b.cloudMid, t),
    cloudHigh: blend(a.cloudHigh, b.cloudHigh, t),
    cape: blend(a.cape, b.cape, t),
    precipRate: blend(a.precipRate, b.precipRate, t),
    stormLevel: t < 0.5 ? a.stormLevel : b.stormLevel,
    fogTopM: blend(a.fogTopM, b.fogTopM, t),
    visibilityM: blend(a.visibilityM, b.visibilityM, t),
    verdict: t < 0.5 ? a.verdict : b.verdict,
    reason: t < 0.5 ? a.reason : b.reason
  };
}

/** The heading that holds `courseDeg` in the wind, and the planner's ground speed on it at `airspeedMps` (null: no progress). */
function crab(airspeedMps: number, courseDeg: number, [u, v]: readonly [number, number]): { readonly headingDeg: number; readonly wingMps: number | null } {
  const sinC = Math.sin(courseDeg * RAD), cosC = Math.cos(courseDeg * RAD), cross = u * cosC - v * sinC;
  return {
    headingDeg: (courseDeg + Math.asin(MathUtils.clamp(-cross / airspeedMps || 0, -1, 1)) / RAD + 360) % 360,
    wingMps: groundSpeedMps(airspeedMps, u * sinC + v * cosC, cross)
  };
}

interface WaySegment {
  readonly m0: number;
  readonly z0: number;
  readonly m1: number;
  readonly z1: number;
  readonly isClimb: boolean;
  readonly durS: number;
}

function buildWaySegments(
  way: readonly (readonly [number, number])[],
  samples: readonly Route3DSample[],
  totalMetres: number
): { readonly segs: readonly WaySegment[]; readonly thermals: readonly ThermalColumnSpec[] } {
  const segs: WaySegment[] = [];
  const thermals: ThermalColumnSpec[] = [];
  for (let i = 0; i < way.length - 1; i++) {
    const [m0, z0] = way[i]!;
    const [m1, z1] = way[i + 1]!;
    const dm = Math.max(0, m1 - m0);
    const dz = z1 - z0;
    const midM = Math.min(totalMetres, (m0 + m1) * 0.5);
    const s = interpolateSample(samples, midM);
    const isClimb = dm < 35 && dz > 35;
    if (isClimb) {
      const durS = Math.max(16, dz / Math.max(0.65, s.climbMps ?? 1.4));
      segs.push({ m0, z0, m1: m0, z1, isClimb: true, durS });
      thermals.push({
        metres: m0,
        lat: s.lat,
        lon: s.lon,
        groundM: s.groundM,
        topM: s.topM === null ? null : Math.max(z1, s.topM),
        climbMps: s.climbMps
      });
    } else if (dm > 1) {
      // The planner's time over the glide.
      segs.push({ m0, z0, m1, z1, isClimb: false, durS: (interpolateSample(samples, m1).timeMs - interpolateSample(samples, m0).timeMs) / 1000 });
    }
  }
  return { segs, thermals };
}

/**
 * Generates a high-resolution 4D flight track matching the route's real sawtooth climbs, glides,
 * multi-altitude winds (`windAtAlt`), wind-triangle crab angles, and forecasted arrival clock.
 */
export function buildFlightTrack(
  samples: readonly Route3DSample[],
  totalMetres: number,
  launchDwellS = 0,
  way?: readonly (readonly [number, number])[],
  airspeedMps = 10.5,
  sinkMps = 1.05
): BuiltTrack {
  if (samples.length === 0) {
    return { points: [], thermals: [], totalDurationS: 1, totalMetres: Math.max(1, totalMetres) };
  }
  const first = samples[0]!;
  const last = samples.at(-1)!;
  const rawDurS = Math.max(60, Number.isFinite(last.timeMs - first.timeMs) ? (last.timeMs - first.timeMs) / 1000 : 0);
  // The planner's own climb-out, in full, so the clock at launch is its start.
  const dwellS = Math.max(0, launchDwellS);
  const mPerDegLonAt = (lat: number) => EQUATOR_M_PER_DEGREE * Math.max(0.2, Math.cos(lat * RAD));

  // The planner's own climbs and glides, where it has them.
  if (way && way.length >= 2) {
    const { segs, thermals } = buildWaySegments(way, samples, totalMetres);
    const rawSegDur = segs.reduce((acc, sg) => acc + sg.durS, 0);
    if (segs.length > 0 && rawSegDur > 1) {
      const points: TrackPoint[] = [];
      let elapsedS = 0;

      // Optional launch thermal climb-out dwell
      if (dwellS > 20) {
        const dwellSteps = Math.max(12, Math.min(48, Math.round(dwellS / 12)));
        const zStart = Math.max(first.groundM + 45, way[0]![1]);
        const zTop = Math.max(zStart + 180, Math.min((first.lclM ?? Infinity) - 60, first.topM ?? zStart));
        for (let i = 0; i < dwellSteps; i++) {
          const f = i / dwellSteps;
          const eS = f * dwellS;
          const altM = mix(zStart, zTop, Math.pow(f, 0.85));
          const wind = flownWind(first, altM);
          const env = Math.sin(Math.min(1, f * 5) * Math.PI * 0.5) * Math.sin(Math.min(1, (1 - f) * 5) * Math.PI * 0.5);
          const radiusM = 110 * env;
          const angle = (eS / 24) * Math.PI * 2;
          const lat = first.lat + (Math.cos(angle) * radiusM) / EQUATOR_M_PER_DEGREE;
          const lon = first.lon + (Math.sin(angle) * radiusM) / mPerDegLonAt(first.lat);
          const headingDeg = ((angle * 180) / Math.PI + 90) % 360;
          const ahead = interpolateSample(samples, Math.min(totalMetres, 600));
          const cDeg = bearingDeg(first.lat, first.lon, ahead.lat, ahead.lon);
          points.push({
            elapsedS: eS,
            // Climbing out until the wing sets off at the first sample's time.
            timeMs: first.timeMs + (eS - dwellS) * 1000,
            metres: 0,
            lat,
            lon,
            centerlineLat: first.lat,
            centerlineLon: first.lon,
            altM,
            groundM: first.groundM,
            headingDeg,
            courseDeg: cDeg,
            rollDeg: 24 * env,
            pitchDeg: 4,
            varioMps: Math.max(0.6, first.climbMps ?? 0),
            wingMps: null,
            windU: wind?.[0] ?? null,
            windV: wind?.[1] ?? null,
            phase: 'dwell',
            verdict: first.verdict,
            sample: first
          });
        }
        elapsedS = dwellS;
      }

      // Emit exact thermal spirals and altitude-wind glides for every sawtooth segment
      const totalPtsBudget = 960;
      for (const seg of segs) {
        const segDur = seg.durS;
        const share = seg.durS / rawSegDur;
        const subSteps = seg.isClimb
          ? Math.max(10, Math.min(44, Math.round(seg.durS / 7)))
          : Math.max(2, Math.min(36, Math.ceil(share * totalPtsBudget)));

        const a = interpolateSample(samples, seg.m0);
        const b = interpolateSample(samples, Math.min(totalMetres, seg.isClimb ? Math.min(totalMetres, seg.m0 + 600) : seg.m1));
        const courseDeg = bearingDeg(a.lat, a.lon, b.lat, b.lon);

        for (let k = 0; k < subSteps; k++) {
          const f = k / subSteps;
          const m = mix(seg.m0, seg.m1, f);
          const s = interpolateSample(samples, m);
          const altM = Math.max(s.groundM + 25, mix(seg.z0, seg.z1, f));
          // A glide keeps the planner's clock and pace; a climb holds the clock.
          const eS = elapsedS + (seg.isClimb ? f * segDur : (s.timeMs - a.timeMs) / 1000);
          const wind = flownWind(s, altM);
          const [wu, wv] = wind ?? STILL;

          let lat = s.lat;
          let lon = s.lon;
          let headingDeg = courseDeg;
          let rollDeg = 0;
          let pitchDeg = -3.2;
          let varioMps = (seg.z1 - seg.z0) / Math.max(1, seg.durS);
          let wingMps: number | null = null;
          let phase: TrackPoint['phase'] = m > totalMetres * 0.94 ? 'approach' : s.waveW >= 0.6 ? 'wave' : 'glide';

          if (seg.isClimb) {
            phase = 'thermal';
            const turns = Math.max(1.2, Math.min(5, (seg.z1 - seg.z0) / 140));
            const env = Math.sin(Math.min(1, f * 5) * Math.PI * 0.5) * Math.sin(Math.min(1, (1 - f) * 5) * Math.PI * 0.5);
            const radiusM = 95 * env;
            const angle = f * turns * Math.PI * 2;
            lat = s.lat + (Math.cos(angle) * radiusM) / EQUATOR_M_PER_DEGREE;
            lon = s.lon + (Math.sin(angle) * radiusM) / mPerDegLonAt(s.lat);
            headingDeg = ((angle * 180) / Math.PI + 90) % 360;
            rollDeg = 22 * env;
            pitchDeg = 3.8;
            varioMps = Math.max(0.5, s.climbMps || varioMps);
          } else {
            ({ headingDeg, wingMps } = crab(airspeedMps, courseDeg, [wu, wv]));
            pitchDeg = phase === 'wave' ? 1.2 : -3.4;
            // The planned height loss per metre, at the wing's own ground speed.
            varioMps = MathUtils.clamp(((seg.z1 - seg.z0) / (seg.m1 - seg.m0)) * (wingMps ?? 0), -2.8, 2.8);
          }

          points.push({
            elapsedS: eS,
            timeMs: seg.isClimb ? a.timeMs : s.timeMs,
            metres: m,
            lat,
            lon,
            centerlineLat: s.lat,
            centerlineLon: s.lon,
            altM,
            groundM: s.groundM,
            headingDeg,
            courseDeg,
            rollDeg,
            pitchDeg,
            varioMps,
            wingMps,
            windU: wind?.[0] ?? null,
            windV: wind?.[1] ?? null,
            phase,
            verdict: s.verdict,
            sample: s
          });
        }
        elapsedS += segDur;
      }

      // Final goal arrival point
      const lastSeg = segs.at(-1)!;
      const lastAlt = Math.max(last.groundM + 20, lastSeg.z1);
      const lastWind = flownWind(last, lastAlt);
      const prevPt = points.at(-1);
      points.push({
        elapsedS,
        timeMs: last.timeMs,
        metres: totalMetres,
        lat: last.lat,
        lon: last.lon,
        centerlineLat: last.lat,
        centerlineLon: last.lon,
        altM: lastAlt,
        groundM: last.groundM,
        headingDeg: prevPt?.headingDeg ?? 0,
        courseDeg: prevPt?.courseDeg ?? 0,
        rollDeg: 0,
        pitchDeg: -4,
        varioMps: -1.2,
        wingMps: prevPt?.wingMps ?? null,
        windU: lastWind?.[0] ?? null,
        windV: lastWind?.[1] ?? null,
        phase: 'approach',
        verdict: last.verdict,
        sample: last
      });

      return { points, thermals, totalDurationS: Math.max(1, elapsedS), totalMetres: Math.max(1, totalMetres) };
    }
  }

  // Fallback when no explicit sawtooth `way` is provided (e.g. V1 routes): synthesize altitude-wind glides & climbs
  const cruiseDurS = Math.max(45, rawDurS);
  const totalDurationS = dwellS + cruiseDurS;
  const steps = Math.min(960, Math.max(30, Math.ceil(totalDurationS / 3)));
  const stepS = totalDurationS / steps;
  const points: TrackPoint[] = [];
  const thermals: ThermalColumnSpec[] = [];
  const startTopAlt = Math.max(first.altM, Math.min((first.lclM ?? Infinity) - 60, first.topM ?? first.altM));

  for (let i = 0; i <= steps; i++) {
    const elapsedS = Math.min(totalDurationS, i * stepS);
    const inDwell = dwellS > 20 && elapsedS < dwellS;
    const progress = inDwell ? 0 : Math.max(0, Math.min(1, (elapsedS - dwellS) / cruiseDurS));
    const metres = progress * totalMetres;

    const s = interpolateSample(samples, metres);
    const ahead = interpolateSample(samples, Math.min(totalMetres, metres + Math.max(250, totalMetres * 0.012)));
    const behind = interpolateSample(samples, Math.max(0, metres - Math.max(250, totalMetres * 0.012)));
    const courseDeg = ahead.metres > behind.metres + 5 ? bearingDeg(behind.lat, behind.lon, ahead.lat, ahead.lon) : 0;

    const dtSpan = Math.max(10, (ahead.timeMs - behind.timeMs) / 1000);
    const slopeVario = (ahead.altM - behind.altM) / dtSpan;
    const isClimbing = !inDwell && slopeVario > 0.35 && (s.climbMps ?? 0) >= 0.45 && progress < 0.94;
    const isWave = !inDwell && !isClimbing && s.waveW >= 0.6;
    const isApproach = !inDwell && progress > 0.93;

    let lat = s.lat;
    let lon = s.lon;
    let altM = Math.max(s.groundM + 25, s.altM);
    const wind = flownWind(s, altM);
    const [wu, wv] = wind ?? STILL;
    let headingDeg = courseDeg;
    let rollDeg = 0;
    let pitchDeg = -3;
    let varioMps = slopeVario;
    let wingMps: number | null = null;
    let phase: TrackPoint['phase'] = isApproach ? 'approach' : isWave ? 'wave' : 'glide';

    if (inDwell) {
      phase = 'dwell';
      const f = elapsedS / dwellS;
      altM = mix(s.groundM + 55, startTopAlt, Math.pow(f, 0.85));
      const env = Math.sin(Math.min(1, f * 5) * Math.PI * 0.5) * Math.sin(Math.min(1, (1 - f) * 5) * Math.PI * 0.5);
      const radiusM = 115 * env;
      const angle = (elapsedS / 26) * Math.PI * 2;
      lat = s.lat + (Math.cos(angle) * radiusM) / EQUATOR_M_PER_DEGREE;
      lon = s.lon + (Math.sin(angle) * radiusM) / mPerDegLonAt(s.lat);
      headingDeg = ((angle * 180) / Math.PI + 90) % 360;
      rollDeg = 24 * env;
      pitchDeg = 4;
      varioMps = Math.max(0.6, s.climbMps ?? 0);
    } else if (isClimbing) {
      phase = 'thermal';
      const radiusM = 85;
      const angle = (elapsedS / 24) * Math.PI * 2;
      lat = s.lat + (Math.cos(angle) * radiusM) / EQUATOR_M_PER_DEGREE;
      lon = s.lon + (Math.sin(angle) * radiusM) / mPerDegLonAt(s.lat);
      headingDeg = ((angle * 180) / Math.PI + 90) % 360;
      rollDeg = 20;
      pitchDeg = 3.5;
      varioMps = Math.max(0.5, Math.min(s.climbMps ?? 0, slopeVario + 0.4));
    } else {
      ({ headingDeg, wingMps } = crab(airspeedMps, courseDeg, [wu, wv]));
      pitchDeg = isWave ? 1.5 : -3.5;
      varioMps = Math.abs(slopeVario) < 0.08 ? (isWave ? Math.max(0.4, s.waveW) : -sinkMps) : Math.max(-2.5, Math.min(3.5, slopeVario));
    }

    points.push({
      elapsedS,
      timeMs: inDwell ? first.timeMs + (elapsedS - dwellS) * 1000 : s.timeMs,
      metres,
      lat,
      lon,
      centerlineLat: s.lat,
      centerlineLon: s.lon,
      altM,
      groundM: s.groundM,
      headingDeg,
      courseDeg,
      rollDeg,
      pitchDeg,
      varioMps,
      wingMps,
      windU: wind?.[0] ?? null,
      windV: wind?.[1] ?? null,
      phase,
      verdict: s.verdict,
      sample: s
    });
  }

  // Pick evenly spaced representative thermals along strong lift sections for fallback mode
  for (let i = 1; i < samples.length - 1; i += Math.max(1, Math.floor(samples.length / 6))) {
    const s = samples[i]!;
    if ((s.climbMps ?? 0) >= 0.8 && (s.topM ?? 0) > s.groundM + 250) {
      thermals.push({ metres: s.metres, lat: s.lat, lon: s.lon, groundM: s.groundM, topM: s.topM, climbMps: s.climbMps });
    }
  }

  return { points, thermals, totalDurationS, totalMetres: Math.max(1, totalMetres) };
}

/** Least forecast climb or wave that lifts a wing, m/s. */
const MIN_CLIMB_MPS = 0.2;
type Flown = Pick<TrackPoint, 'phase' | 'varioMps'> & { readonly sample: Pick<Route3DSample, 'climbMps' | 'waveW'> };

/** Climb of the planned height, m/s; null where it only follows rising ground. */
export function planClimbMps({ varioMps, sample }: Flown): number | null {
  return varioMps > 0 && Math.max(sample.climbMps ?? 0, sample.waveW) < MIN_CLIMB_MPS ? null : varioMps;
}

/** Distance over the ground per height lost, from the wing's ground speed and sink; null in a climb or without progress. */
export function glideRatioOf({ phase, varioMps }: Flown, groundMps: number | null, sinkMps: number, isPlanned: boolean): number | null {
  const isClimbing = phase === 'dwell' || phase === 'thermal' || (isPlanned && varioMps > 0);
  return isClimbing || !groundMps ? null : groundMps / sinkMps;
}

/** Whether the planner gets the wing `metres` from the start. */
export const reaches = (metres: number, reachM: number | null | undefined): boolean => reachM == null || metres <= reachM + 1;

/** The readout's ground speed, and the wing's for its glide ratio, m/s: the planner's where it has one; none past `reachM`. */
export function speedsAt(
  { metres, sample: { speedMps }, wingMps }: Pick<TrackPoint, 'metres' | 'sample' | 'wingMps'>,
  { reachM, airspeedMps, planAirspeedMps }: Pick<Route3DData, 'reachM' | 'airspeedMps' | 'planAirspeedMps'>
): { readonly groundMps: number; readonly wingMps: number | null } {
  if (!reaches(metres, reachM)) return { groundMps: 0, wingMps: null };
  return {
    groundMps: speedMps ?? wingMps ?? 0,
    // At the wing's speed in the planner's own wind, so the ratio agrees with the ground speed beside it.
    wingMps: speedMps !== undefined && planAirspeedMps !== undefined && airspeedMps !== undefined ? Math.max(0, speedMps + airspeedMps - planAirspeedMps) : wingMps
  };
}

/** Where the fly-along turns back, s: where the planner stops making progress, else the end. */
export const playEndS = (track: BuiltTrack, reachM: number | null | undefined): number =>
  reachM == null ? track.totalDurationS : elapsedForMetres(track, reachM);

export function interpolateTrackByTime(track: BuiltTrack, elapsedS: number): TrackPoint {
  const pts = track.points;
  if (pts.length <= 1) return pts[0]!;
  if (elapsedS <= pts[0]!.elapsedS) return pts[0]!;
  const last = pts.at(-1)!;
  if (elapsedS >= last.elapsedS) return last;

  let lo = 0;
  let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid]!.elapsedS <= elapsedS) lo = mid;
    else hi = mid;
  }
  const a = pts[lo]!;
  const b = pts[hi]!;
  const t = Math.max(0, Math.min(1, (elapsedS - a.elapsedS) / Math.max(1e-4, b.elapsedS - a.elapsedS)));
  return blendTrackPoint(a, b, t);
}

export function elapsedForMetres(track: BuiltTrack, metres: number): number {
  const pts = track.points;
  if (pts.length <= 1) return 0;
  if (metres <= 0) return 0;
  const last = pts.at(-1)!;
  if (metres >= last.metres) return last.elapsedS;

  let lo = 0;
  let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid]!.metres <= metres) lo = mid;
    else hi = mid;
  }
  const a = pts[lo]!;
  const b = pts[hi]!;
  const span = b.metres - a.metres;
  if (span <= 1e-3) return b.elapsedS;
  const t = Math.max(0, Math.min(1, (metres - a.metres) / span));
  return mix(a.elapsedS, b.elapsedS, t);
}

function blendTrackPoint(a: TrackPoint, b: TrackPoint, t: number): TrackPoint {
  return {
    elapsedS: mix(a.elapsedS, b.elapsedS, t),
    timeMs: mix(a.timeMs, b.timeMs, t),
    metres: mix(a.metres, b.metres, t),
    lat: mix(a.lat, b.lat, t),
    lon: mix(a.lon, b.lon, t),
    centerlineLat: mix(a.centerlineLat, b.centerlineLat, t),
    centerlineLon: mix(a.centerlineLon, b.centerlineLon, t),
    altM: mix(a.altM, b.altM, t),
    groundM: mix(a.groundM, b.groundM, t),
    headingDeg: lerpAngleDeg(a.headingDeg, b.headingDeg, t),
    courseDeg: lerpAngleDeg(a.courseDeg, b.courseDeg, t),
    rollDeg: mix(a.rollDeg, b.rollDeg, t),
    pitchDeg: mix(a.pitchDeg, b.pitchDeg, t),
    varioMps: mix(a.varioMps, b.varioMps, t),
    wingMps: a.wingMps !== null && b.wingMps !== null ? mix(a.wingMps, b.wingMps, t) : (t < 0.5 ? a : b).wingMps,
    windU: blend(a.windU, b.windU, t),
    windV: blend(a.windV, b.windV, t),
    phase: t < 0.5 ? a.phase : b.phase,
    verdict: t < 0.5 ? a.verdict : b.verdict,
    sample: t < 0.5 ? a.sample : b.sample
  };
}
