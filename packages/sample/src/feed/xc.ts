/** Synthetic XC reach field and XC route suggestions for the sample Alps week (`/demo.html` and tests). */
import {
  choiceKey,
  mapReading,
  ready,
  type Choice,
  type Field,
  type Reading,
  type Run,
  type Standing,
  type XcEstimate,
  type XcMode,
  type XcOptions,
  type XcPolar,
  type XcTask,
  type XcWindow
} from '@av/feed';
import { distance, isDark, kmh, latLon, step, xy, type Pos } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { clamp } from '@av/sky/math';
import { dayOf } from '../weather/days.ts';
import type { Weather } from '../weather/index.ts';
import { HEIGHT, WIDTH } from '../weather/terrain.ts';
import type { Maps } from './maps.ts';
import { isInside, local, type Outside } from './outside.ts';
import type { Runs } from './runs.ts';
import { slotOf } from './weeks.ts';

const POLAR_FACTOR: Readonly<Record<XcPolar, number>> = {
  'pg-club': 0.85,
  'pg-sport': 1,
  'pg-comp': 1.16,
  'hang-glider': 1.4
};
const POLAR_TRIM: Readonly<Record<XcPolar, number>> = {
  'pg-club': kmh(36),
  'pg-sport': kmh(39),
  'pg-comp': kmh(42),
  'hang-glider': kmh(50)
};
const DAYLIGHT_HOURS = [9, 10, 11, 12, 13, 14, 15, 16, 17, 18] as const;

function isHazardAt(weather: Weather, x: number, y: number, t: number): boolean {
  if (weather.storm(x, y, t) >= 2 || weather.rain(x, y, t) >= 0.8) return true;
  const speed = Math.hypot(...weather.wind(x, y, weather.ground(x, y) + 100, t));
  return speed >= 34;
}

function kmAt(weather: Weather, x: number, y: number, t: number, options: XcOptions): number {
  const climb = weather.climb(x, y, t);
  if (climb < 0.4) return 0;
  const depth = Math.max(0, weather.top(x, y, t) - weather.ground(x, y));
  const base = clamp(climb * 44 + depth * 0.025, 0, 210);
  const shapeFactor = options.shape === 'triangle' ? 0.68 : 1;
  return base * shapeFactor * POLAR_FACTOR[options.polar];
}

function bearingAt(weather: Weather, x: number, y: number, t: number): number {
  const [east, south] = weather.wind(x, y, weather.ground(x, y) + 500, t);
  const deg = (Math.atan2(east, -south) * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

function makeTask(
  origin: Pos,
  mode: XcMode,
  scaleKm: number,
  polar: XcPolar,
  { startMs, dwellS, turn = 0 }: { readonly startMs: number; readonly dwellS: number; readonly turn?: number }
): XcTask {
  const radiusM = scaleKm * 1000;
  let points: Pos[];
  let closed = true;
  let xcMultiplier = 1;
  if (mode === 'fai') {
    points = [origin, step(origin, 200 + turn, radiusM * 0.34), step(origin, 265 + turn, radiusM * 0.33), origin];
    xcMultiplier = 1.6;
  } else if (mode === 'flat') {
    points = [origin, step(origin, 195 + turn, radiusM * 0.42), step(origin, 240 + turn, radiusM * 0.34), origin];
    xcMultiplier = 1.4;
  } else if (mode === 'oar') {
    points = [origin, step(origin, 225 + turn, radiusM * 0.5), origin];
  } else {
    const p1 = step(origin, 215 + turn, radiusM * 0.52);
    points = [origin, p1, step(p1, 245 + turn, radiusM * 0.48)];
    closed = false;
  }
  const legs = points.slice(1).map((to, i) => distance(points[i]!, to));
  const metres = legs.reduce((a, b) => a + b, 0);
  const baseSpeed = kmh(22 * POLAR_FACTOR[polar]);
  const legSpeeds = legs.map((_, i) => baseSpeed * (i % 2 === 0 ? 0.88 : 1.14));
  const cruiseS = legs.reduce((sum, len, i) => sum + len / legSpeeds[i]!, 0);
  const totalS = dwellS + cruiseS;
  return {
    mode,
    closed,
    metres,
    xcMultiplier,
    xcPoints: (metres / 1000) * xcMultiplier,
    legShares: legs.map(len => len / Math.max(1, metres)),
    legSpeeds,
    launchDwellS: dwellS,
    startMs,
    arrivalMs: startMs + Math.round(totalS * 1000),
    averageSpeedMps: metres / Math.max(1, totalS),
    cruxClearanceM: 420,
    meanClimbMps: 1.8,
    robustLate30m: true,
    domainClipped: false,
    turnpoints: points.map(at => ({ at }))
  };
}

function buildSampleField(
  from: Weather,
  run: Run,
  outside: Outside,
  options: XcOptions,
  slot: number,
  ms: number
): Field {
  const day = dayOf(slot);
  const evalAt = (px: number, py: number) => {
    const [lx, ly] = local([px, py]);
    if (lx < 0 || ly < 0 || lx >= WIDTH || ly >= HEIGHT) return { status: 'outside' as const, km: 0, peakH: null };
    if (options.window === 'day') {
      let bestKm = 0;
      let bestH: number | null = null;
      let haz = false;
      for (const h of DAYLIGHT_HOURS) {
        const ht = day * 24 + h;
        if (isHazardAt(from, lx, ly, ht)) {
          haz = true;
          continue;
        }
        const km = kmAt(from, lx, ly, ht, options);
        if (km > bestKm) {
          bestKm = km;
          bestH = ht;
        }
      }
      if (bestKm < 10 && haz) return { status: 'hazard' as const, km: 0, peakH: null };
      return { status: 'valid' as const, km: bestKm, peakH: bestH };
    }
    if (isDark(latLon([px, py]), ms)) return { status: 'dark' as const, km: 0, peakH: null };
    if (isHazardAt(from, lx, ly, slot)) return { status: 'hazard' as const, km: 0, peakH: null };
    return { status: 'valid' as const, km: kmAt(from, lx, ly, slot, options), peakH: slot };
  };
  return {
    from: run,
    approximate: false,
    at(px, py) {
      const s = evalAt(px, py);
      if (s.status === 'outside') return undefined;
      return s.status === 'valid' && s.km > 0 ? s.km * 1000 : null;
    },
    hazardAt: (px, py) => evalAt(px, py).status === 'hazard',
    bearingAt(px, py) {
      const s = evalAt(px, py);
      if (s.status !== 'valid' || s.km <= 0) return null;
      const [lx, ly] = local([px, py]);
      return bearingAt(from, lx, ly, s.peakH ?? slot);
    },
    peakAt(px, py) {
      if (options.window !== 'day') return null;
      const s = evalAt(px, py);
      return s.status === 'valid' && s.peakH !== null ? outside.clock.ms(s.peakH) : null;
    }
  };
}

interface EstimateQuery extends Pick<XcEstimate, 'controlled'> {
  readonly origin: Standing;
  readonly polar: XcPolar;
  readonly ms: number;
  readonly startMode: XcWindow;
}

function buildSampleEstimate(from: Weather, run: Run, outside: Outside, query: EstimateQuery): XcEstimate {
  const { origin, polar, ms, startMode, controlled } = query;
  const t = outside.clock.t(ms);
  const slot = slotOf(t);
  const day = dayOf(slot);
  const at = xy(origin.lat, origin.lon);
  const [lx, ly] = local(at);
  const base = {
    from: run,
    controlled,
    polar,
    trimSpeedMps: POLAR_TRIM[polar],
    localSolarDate: outside.clock.date(day)
  };
  let openKm = 0;
  let startMs = ms;
  if (startMode === 'day') {
    const minH = day === 0 && outside.clock.now < 18 ? Math.max(9, Math.ceil(outside.clock.now)) : 9;
    let haz = false;
    let bestH = Math.max(minH, 13);
    for (const h of DAYLIGHT_HOURS) {
      if (h < minH) continue;
      const ht = day * 24 + h;
      if (isHazardAt(from, lx, ly, ht)) {
        haz = true;
        continue;
      }
      const km = kmAt(from, lx, ly, ht, { shape: 'open', window: 'hour', polar });
      if (km <= openKm) continue;
      openKm = km;
      if (h >= 11 && h <= 14) bestH = h;
    }
    if (openKm < 12) return { ...base, recommendedMode: null, unflyableReason: haz ? 'hazard' : 'no-lift', routes: [] };
    startMs = outside.clock.ms(day * 24 + (minH <= 13 && openKm >= 12 ? 13 : bestH));
  } else {
    if (isDark(origin, ms)) return { ...base, recommendedMode: null, unflyableReason: 'no-daylight', routes: [] };
    if (isHazardAt(from, lx, ly, slot))
      return { ...base, recommendedMode: null, unflyableReason: 'hazard', routes: [] };
    openKm = kmAt(from, lx, ly, slot, { shape: 'open', window: 'hour', polar });
    if (openKm < 12) return { ...base, recommendedMode: null, unflyableReason: 'no-lift', routes: [] };
    startMs = outside.clock.ms(Math.max(t, day * 24 + 11));
  }
  const routes: XcTask[] = [
    makeTask(at, 'fai', Math.min(28, openKm * 0.35), polar, { startMs, dwellS: 600 }),
    makeTask(at, 'flat', Math.min(24, openKm * 0.3), polar, { startMs, dwellS: 600 }),
    makeTask(at, 'oar', Math.min(22, openKm * 0.28), polar, { startMs, dwellS: 480 }),
    makeTask(at, 'open', Math.min(30, openKm * 0.38), polar, { startMs, dwellS: 480 })
  ];
  const alternatives = [
    makeTask(at, 'fai', Math.min(26, openKm * 0.33), polar, { startMs, dwellS: 600, turn: 110 }),
    makeTask(at, 'open', Math.min(28, openKm * 0.36), polar, { startMs, dwellS: 480, turn: 90 }),
    makeTask(at, 'open', Math.min(26, openKm * 0.34), polar, { startMs, dwellS: 480, turn: -80 })
  ];
  return { ...base, recommendedMode: 'fai', unflyableReason: null, routes, alternatives };
}

export function createSampleXc(outside: Outside, runs: Runs, maps: Maps) {
  const fields = new Cache<string, Field>(24);
  const estimates = new Cache<string, XcEstimate>(24);

  function xc(options: XcOptions, ms: number, choice: Choice): Reading<Field> {
    const t = outside.clock.t(ms);
    const slot = slotOf(t);
    const day = dayOf(slot);
    const key = [
      options.shape,
      options.window,
      options.polar,
      options.window === 'day' ? day : slot,
      choiceKey(choice)
    ].join('|');
    return mapReading(maps.over(t, choice), from =>
      fields.of(key, () => buildSampleField(from, runs.on(day, choice)!, outside, options, slot, ms))
    );
  }

  function xcRoutes(
    origin: Standing,
    ms: number,
    polar: XcPolar,
    choice: Choice,
    startMode: XcWindow = 'hour',
    controlled?: XcEstimate['controlled']
  ): Reading<XcEstimate> {
    const shut = outside.shut(origin);
    if (shut) return shut;
    const t = outside.clock.t(ms);
    const slot = slotOf(t);
    const day = dayOf(slot);
    if (!isInside(origin)) {
      return ready({
        from: runs.on(day, choice) ?? runs.all()[0]!,
        polar,
        controlled,
        trimSpeedMps: POLAR_TRIM[polar],
        localSolarDate: outside.clock.date(day),
        recommendedMode: null,
        unflyableReason: 'outside-domain',
        routes: []
      });
    }
    const key = [
      origin.lat.toFixed(4),
      origin.lon.toFixed(4),
      startMode === 'day' ? `d${day}` : slot,
      polar,
      controlled,
      choiceKey(choice)
    ].join('|');
    return mapReading(maps.over(startMode === 'day' ? day * 24 + 12 : t, choice), from =>
      estimates.of(key, () =>
        buildSampleEstimate(from, runs.on(day, choice)!, outside, { origin, polar, ms, startMode, controlled })
      )
    );
  }

  return { xc, xcRoutes };
}
