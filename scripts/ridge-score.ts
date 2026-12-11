// Scores the ridge rule against station wind (plan c2-ridge-plan-v5 §4, §7). Pure: parsing, labels, verdicts, metrics.
import { gustWindowExcessKmh } from '@av/soaring';
import { ALOFT_M, FIT_ON, launchFit, launchOff } from '../apps/preview/src/features/sites/launch-fit';
import { RIDGE_HEIGHTS, ridgeLift, soarable, type RidgeHour, type RidgeTuning } from '../apps/preview/src/features/sites/ridge-lift';
import type { RidgeTerrain } from '../apps/preview/src/features/sites/ridge-terrain';
import type { Site } from '../apps/preview/src/features/sites/site-catalog';

const KMH = 3.6, KT = 1.852, RAD = Math.PI / 180;
const angle = (a: number, b: number) => Math.abs(((a - b) % 360 + 540) % 360 - 180);

/** One station hour: mean and gust km/h, direction (null when variable or calm), weather flags, ceiling m MSL. */
export interface StationHour { readonly kmh: number; readonly gustKmh: number | null; readonly fromDeg: number | null; readonly wet: boolean; readonly storm: boolean; readonly visKm: number | null; readonly ceilingM: number | null }

/** Hour labels (plan §4.1); null where the hour is unlabelled. Edges sit between whole knots: good 7–10 kt, strong from 14 kt, light to 4 kt. */
export type HourLabel = 'good' | 'strong' | 'light' | 'off';
const GOOD_DEG = 35, OFF_DEG = 70, OFF_KMH = 8, GOOD_KMH: readonly [number, number] = [12.9, 19], GOOD_GUST = 35;
const STRONG_KMH = 25, STRONG_GUST = 40, LIGHT_KMH = 8, BLOWN_KMH = 32, BLOWN_GUST = 45, VIS_KM = 3, CEILING_ABOVE_M = 100;

/** `null` dir = no direction; on the face = within ±35° of any face. */
export function hourLabel(obs: StationHour, faces: readonly number[], crestM: number): { label: HourLabel | null; blown: 'strength' | 'storm' | 'off' | null } {
  const off = obs.fromDeg === null ? null : Math.min(...faces.map(f => angle(obs.fromDeg!, f)));
  const on = off !== null && off <= GOOD_DEG;
  const strong = on && (obs.kmh >= STRONG_KMH || (obs.gustKmh ?? 0) >= STRONG_GUST);
  const blownStrength = on && (obs.kmh >= BLOWN_KMH || (obs.gustKmh ?? 0) >= BLOWN_GUST);
  const isOff = off !== null && off > OFF_DEG && obs.kmh >= OFF_KMH;
  const blown = blownStrength ? 'strength' : obs.storm ? 'storm' : isOff ? 'off' : null;
  if (isOff) return { label: 'off', blown };
  if (strong) return { label: 'strong', blown };
  if (on && obs.kmh <= LIGHT_KMH) return { label: 'light', blown };
  const clear = !obs.wet && !obs.storm && (obs.visKm === null || obs.visKm >= VIS_KM) && (obs.ceilingM === null || obs.ceilingM >= crestM + CEILING_ABOVE_M);
  if (on && clear && obs.kmh >= GOOD_KMH[0] && obs.kmh <= GOOD_KMH[1] && (obs.gustKmh ?? 0) <= GOOD_GUST) return { label: 'good', blown };
  return { label: null, blown };
}

const num = (s: string | undefined) => s === undefined || s === '' || s === 'M' || s === 'T' ? null : Number(s);

/** IEM asos.py `onlycomma` rows by UTC hour (observation within ±20 min of the hour, nearest wins); `elevM` turns ceilings to MSL. */
export function parseIem(csv: string, elevM: number): Map<number, StationHour> {
  const [head, ...rows] = csv.trim().split('\n'), cols = head!.split(','), at = (name: string) => cols.indexOf(name);
  const best = new Map<number, { gap: number; obs: StationHour }>();
  for (const row of rows) {
    const c = row.split(','), t = Date.parse(`${c[at('valid')]!.replace(' ', 'T')}:00Z`), kt = num(c[at('sknt')]);
    if (!Number.isFinite(t) || kt === null) continue;
    const hour = Math.round(t / 3_600_000) * 3_600_000, gap = Math.abs(t - hour);
    if (gap > 20 * 60_000) continue;
    const wx = (c[at('wxcodes')] ?? '').split(' ').filter(w => w && !w.startsWith('VC'));
    const drct = num(c[at('drct')]), gust = num(c[at('gust')]), vsby = num(c[at('vsby')]);
    let ceilingM: number | null = null;
    for (let i = 1; i <= 4; i++) {
      const cover = c[at(`skyc${i}`)], base = num(c[at(`skyl${i}`)]);
      if (base !== null && (cover === 'BKN' || cover === 'OVC' || cover === 'VV ' || cover === 'VV')) { ceilingM = elevM + base * 0.3048; break; }
    }
    const obs: StationHour = {
      kmh: kt * KT, gustKmh: gust === null ? null : gust * KT, fromDeg: kt === 0 || drct === null ? null : drct,
      wet: wx.some(w => /RA|DZ|SN|GR|GS|PL|SG|UP|TS/.test(w)), storm: wx.some(w => w.includes('TS')), visKm: vsby === null ? null : vsby * 1.609, ceilingM
    };
    const known = best.get(hour);
    if (!known || gap < known.gap) best.set(hour, { gap, obs });
  }
  return new Map([...best].map(([h, { obs }]) => [h, obs]));
}

/** NOAA CO-OPS `product=wind&interval=h&units=metric` CSV (m/s) by UTC hour; weather comes from `wx` (a METAR by hour). */
export function parseCoops(csv: string, wx: ReadonlyMap<number, StationHour>): Map<number, StationHour> {
  const out = new Map<number, StationHour>();
  if (!csv.startsWith('Date Time')) throw new Error(`CO-OPS: not a wind table: ${csv.slice(0, 120)}`);
  for (const row of csv.trim().split('\n').slice(1)) {
    const [time, speed, dir, , gust] = row.split(',').map(s => s.trim()), t = Date.parse(`${time!.replace(' ', 'T')}:00Z`), mps = num(speed);
    if (!Number.isFinite(t) || mps === null) continue;
    const w = wx.get(t), g = num(gust);
    out.set(t, { kmh: mps * KMH, gustKmh: g === null ? null : g * KMH, fromDeg: mps === 0 ? null : num(dir), wet: w?.wet ?? false, storm: w?.storm ?? false, visKm: w?.visKm ?? null, ceilingM: w?.ceilingM ?? null });
  }
  return out;
}

/** Open-Meteo hourly response (any lead suffix already stripped from the keys). */
export interface OpenMeteo { readonly elevation: number; readonly hourly: Readonly<Record<string, readonly (number | string | null)[]>> }
const LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700];

/**
 * Model hours as the map would hold them, keyed by UTC ms. `compression` false drops the PBL input; `gustWindowH` is the
 * window of an interval-maximum gust (0 for a valid-time gust), whose excess comes off as in the app.
 */
export function modelHours(om: OpenMeteo, compression: boolean, gustWindowH: number): Map<number, { hour: RidgeHour; aloft750: { mps: number; fromDeg: number } | null }> {
  const h = om.hourly, out = new Map<number, { hour: RidgeHour; aloft750: { mps: number; fromDeg: number } | null }>(), elev = om.elevation;
  const v = (name: string, i: number) => { const x = h[name]?.[i]; return typeof x === 'number' ? x : null; };
  const ALOFT = RIDGE_HEIGHTS.indexOf(ALOFT_M as (typeof RIDGE_HEIGHTS)[number]);
  (h.time ?? []).forEach((time, i) => {
    const ws = v('wind_speed_10m', i), wd = v('wind_direction_10m', i);
    if (ws === null || wd === null) return;
    const anchors: { z: number; u: number; v: number }[] = [];
    const add = (agl: number | null, s: number | null, d: number | null) => { if (agl !== null && agl > 10 && s !== null && d !== null) anchors.push({ z: agl, u: -s * Math.sin(d * RAD), v: -s * Math.cos(d * RAD) }); };
    for (const m of [80, 120, 180]) add(m, v(`wind_speed_${m}m`, i), v(`wind_direction_${m}m`, i));
    for (const p of LEVELS) { const gh = v(`geopotential_height_${p}hPa`, i); add(gh === null ? null : gh - elev, v(`wind_speed_${p}hPa`, i), v(`wind_direction_${p}hPa`, i)); }
    anchors.sort((a, b) => a.z - b.z);
    const profile = [{ z: 10, u: -ws * Math.sin(wd * RAD), v: -ws * Math.cos(wd * RAD) }, ...anchors.filter((a, j) => j === 0 || a.z > anchors[j - 1]!.z)];
    const aloft = RIDGE_HEIGHTS.map(z => {
      const k = profile.findIndex(p => p.z >= z);
      if (k <= 0) return null;
      const lo = profile[k - 1]!, hi = profile[k]!, f = (z - lo.z) / (hi.z - lo.z), u = lo.u + (hi.u - lo.u) * f, vv = lo.v + (hi.v - lo.v) * f;
      return { mps: Math.hypot(u, vv), fromDeg: (Math.atan2(-u, -vv) / RAD + 360) % 360 };
    });
    const t2 = v('temperature_2m', i), td = v('dew_point_2m', i), gust = v('wind_gusts_10m', i), spread = t2 === null || td === null ? null : t2 - td;
    out.set(Date.parse(`${time}:00Z`), {
      aloft750: aloft[ALOFT] ?? null,
      hour: {
        modelTerrainM: Number.isFinite(elev) ? elev : null, ground: { mps: ws, fromDeg: wd }, aloft,
        gustKmh: gust === null ? null : gust * KMH - (gustWindowH ? gustWindowExcessKmh(gustWindowH) : 0), stars: null, night: v('is_day', i) === 0,
        wet: (v('precipitation', i) ?? 0) >= 1 || (v('weather_code', i) ?? 0) >= 95, spreadK: spread, lowCloudPct: v('cloud_cover_low', i),
        cloudBaseM: spread === null || !Number.isFinite(elev) ? null : elev + 2 + 125 * Math.max(0, spread),
        pblAglM: compression ? v('boundary_layer_height', i) : null
      }
    });
  });
  return out;
}

/** Baseline B1, the 10 m-only rule: not off, gust and wind aloft read, 10 m wind within ±40° of a face and [lo, hi] km/h, daylight. */
export interface Baseline { readonly lo: number; readonly hi: number }
const B1_DEG = 40;

/** Per model hour: whether the tier, plain `FIT_ON` and B1 say soarable. */
export function verdicts(site: Pick<Site, 'wind' | 'windEstimated'>, terrain: RidgeTerrain, m: { hour: RidgeHour; aloft750: { mps: number; fromDeg: number } | null }, b1: Baseline, tuning?: RidgeTuning) {
  const on = launchFit(site, m.hour.ground, m.aloft750, m.hour.gustKmh) === FIT_ON, kmh = m.hour.ground.mps * KMH, rule = ridgeLift(terrain, m.hour, tuning);
  const ready = !!m.aloft750 && m.hour.gustKmh !== null && !launchOff(site, m.hour.ground, m.aloft750, m.hour.gustKmh);
  const faced = terrain.faces.some(f => angle(m.hour.ground.fromDeg, f.alphaDeg) <= B1_DEG);
  return {
    tier: soarable(site, m.hour, m.aloft750, rule), on, b1: ready && faced && !m.hour.night && kmh >= b1.lo && kmh <= b1.hi,
    reason: !ready ? 'launch off or unread' : rule?.reason ?? (rule ? null : 'nodata')
  };
}

/** Wilson 95 % interval for k of n. */
export function wilson(k: number, n: number): [number, number] {
  if (!n) return [0, 1];
  const z = 1.96, p = k / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

/** The calendar date and hour at `ms` in `zone`. */
const formats = new Map<string, Intl.DateTimeFormat>();
export function localHour(ms: number, zone: string): { date: string; hour: number } {
  let format = formats.get(zone);
  if (!format) formats.set(zone, format = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }));
  const parts = Object.fromEntries(format.formatToParts(new Date(ms)).map(p => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}
