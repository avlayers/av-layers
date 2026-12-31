import { OCTANT_DEG, OCTANTS } from '@av/contracts/weather';
import { HOUR_MS } from '@av/contracts/time';
import { checkedHour, nativeCloud, pointCardValues, surfaceVisibilityM, SURFACE_VISIBILITY_BANDS_M, wholeStars, zoneClock, type PinnedBuild, type PointFrame, type siteDay } from '@av/client';
import { ALL_GOOD, assessLaunchFit, CALM_MPS, FIT_CROSS, FIT_OFF, FIT_ON, GUST_CROSS_KMH, sectorLevel } from '@av/client/launch-fit';
import type { Site } from '@av/client/sites';
import { CLOUD_SUPPORT_MASK, type LayerId } from '@av/contracts/layers';
import { KPH_PER_MPS, cloudBaseM } from '@av/contracts/units';
import type { Light } from '@av/pilot';

/** Never assessed. `launch-fit` leaves the list where the launch's facing is known; `compare` assesses model agreement and run change. */
export const NOT_ASSESSED = ['launch-fit', 'model-agreement', 'run-change', 'true-terrain', 'foehn', 'lee', 'wave', 'wind-shear-aloft', 'valley-wind', 'airspace'] as const;
// #1569. Ground mismatch qualifies the wind reading independently of headroom in the window score.
export const MAX_WIND_HEIGHT_ERROR_M = 300;
const WINDOW_RANK = { maxClearHours: 4, perClearHour: 0.5, penalty: 0.5 } as const;
const XC_BRIDGE_HOURS = 2;
export const windHeightUncertain = (groundM: number | null, heightM: number | undefined): boolean =>
  groundM === null || heightM === undefined || Math.abs(groundM - heightM) > MAX_WIND_HEIGHT_ERROR_M;
/** Less lift than this above launch leaves little room to soar. */
export const LOW_LIFT_M = 300;
/** Below this the app's visibility map marks the air as reduced. */
const LOW_VISIBILITY_M = SURFACE_VISIBILITY_BANDS_M.reduced;
/** Below this fog, or heavy rain or snow, hides the ground: such an hour never speaks for a window that has a clearer one. */
const FOG_M = SURFACE_VISIBILITY_BANDS_M.veryLow;
/** What "mellow" means here: under the limits students, tandem pilots and calm-air pilots often fly by. */
export const MELLOW = { wind: 15, gust: 20, climb: 1.2 } as const;
/** What ends a window or a run where the hourly data stops and the daylight goes on. */
const CUT = 'hourly-forecast-ends';
/** Windows an answer lists a day, best ones kept. */
export const WINDOWS = 2;
/** The launch check's reasons whose names a hazard or `not_assessed` already uses, with its own lower limits. */
const LAUNCH_LIMIT: Readonly<Record<string, string>> = { 'strong-wind': 'wind-over-launch-limit', gusts: 'gusts-over-launch-limit', 'wind-aloft': 'wind-aloft-over-launch-limit', lee: 'wind-aloft-from-behind' };

/** The pilot's own limits. A `max` is inclusive; the directions run clockwise. */
interface Limits {
  readonly min_wind_kmh?: number | undefined;
  readonly max_wind_kmh?: number | undefined;
  readonly max_gust_kmh?: number | undefined;
  readonly max_climb_mps?: number | undefined;
  readonly min_lift_above_launch_m?: number | undefined;
  readonly wind_from_deg?: number | undefined;
  readonly wind_to_deg?: number | undefined;
}
/** What an hour must meet to count: the goal, the pilot's limits, and the local hours that start at `from` or later and before `to`. */
export interface Rules { readonly goal: 'soaring' | 'mellow' | 'wind'; /** Rank by the run a flight could stay up through. */ readonly xc?: boolean; readonly limits?: Limits | undefined; readonly between?: { readonly from: string; readonly to: string } | undefined }
/** What a call may ask for. Cross-country opens the windows soaring does, and ranks them by what follows. */
export type Goal = Rules['goal'] | 'xc';
export const rulesOf = ({ goal = 'soaring', limits, between }: { readonly goal?: Goal | undefined } & Pick<Rules, 'limits' | 'between'>): Rules =>
  ({ ...(goal === 'xc' ? { goal: 'soaring', xc: true } : { goal }), limits, between });
/** The reason a fully read hazard hour has no stars: it keeps the hour out of windows, and no answer lists it. */
export const NO_STARS = 'no-stars';
/** Why an hour does not count. Answers show `id`; `kind` lets a caller set some aside, such as the launch fit once a pilot is in the air. */
interface Reason { readonly id: string; readonly kind: 'hazard' | 'launch_fit' | 'unchecked' | 'height' | 'goal' | 'limit' }

/** The most wind, gust and climb an hour may have: the pilot's own number, or mellow's, which an hour must stay under. */
const ceilings = ({ goal, limits }: Rules) => (['wind', 'gust', 'climb'] as const).flatMap(about => {
  const own = about === 'climb' ? limits?.max_climb_mps : limits?.[`max_${about}_kmh`], max = own ?? (goal === 'mellow' ? MELLOW[about] : undefined);
  return max === undefined ? [] : [{ about, max, own: own !== undefined, over: (read: number) => own === undefined ? read >= max : read > max }];
});

const value = (frame: PointFrame, layer: LayerId): number | null => {
  const cell = frame.layers[layer];
  return cell?.status === 'valid' && typeof cell.value === 'number' && Number.isFinite(cell.value) ? cell.value : null;
};
export const round = (n: number | null | undefined, digits = 0): number | null => n == null || !Number.isFinite(n) ? null : Math.round(n * 10 ** digits) / 10 ** digits;
/** Compact visibility in 10 m steps, floored so a reading never crosses a warning band upward. */
const floor10 = (n: number): number => Math.floor(n / 10) * 10;
export const reading = <K extends string>(key: K, n: number | null): Partial<Record<K, number>> =>
  n === null ? {} : { [key]: n } as Record<K, number>;
export const degrees = (deg: number | null | undefined): number | null => deg == null ? null : Math.round(deg) % 360;

/**
 * One hour as the point card reads it (`pointCardValues`, without the map's 750 m override), plus the app's hour verdict.
 * An outlook hour skips the launch gust check, so it reads clear only as unknown.
 */
export function hourOf(frame: PointFrame, build: PinnedBuild, timeZone: string, mapFrame: boolean, now: number, card = pointCardValues(frame, build), light: Light = 'day') {
  const stars = card.stars, cloud = nativeCloud(frame), visibility = surfaceVisibilityM(frame.layers.visibility);
  // A storm search cut short at a grid edge leaves the hour unchecked, though the app's verdict ignores it.
  const edge = !!stars?.boundaryIncomplete, verdict = stars ? checkedHour(stars) : 'unknown' as const;
  const storm = stars?.hazards.find(hazard => hazard.id === 'storm');
  return {
    local_time: localTime(Date.parse(frame.validTime), timeZone),
    valid_utc: frame.validTime,
    // The hour the pilot is in stays current until it ends.
    ...(Date.parse(frame.validTime) + HOUR_MS <= now ? { past: true } : {}),
    ...(mapFrame ? {} : { outlook: true }),
    ...(light === 'dusk' ? { dusk: true } : {}),
    ...(light === 'dark' ? { dark: true } : {}),
    checked: (!mapFrame || edge) && verdict === 'clear' ? 'unknown' as const : verdict,
    stars: stars?.status === 'valid' ? stars.stars : null,
    limit: stars?.limit ?? null,
    hazards: stars?.hazards.map(hazard => hazard.id) ?? [],
    ...(stars?.cautions?.length ? { cautions: stars.cautions } : {}),
    ...(storm && 'level' in storm && storm.level ? { storm_level: storm.level } : {}),
    advisories: stars?.advisories ?? [],
    ...(stars?.lowCloud ? { low_cloud: true } : {}),
    ...(visibility !== null && visibility < LOW_VISIBILITY_M ? { visibility_m: floor10(visibility) } : {}),
    missing_checks: [...stars ? stars.missing : [], ...stars?.status === 'valid' || stars?.status === 'hazard' ? [] : ['rating'], ...edge ? ['storm-neighbourhood'] : [], ...mapFrame ? [] : ['launch-gust']],
    wind_10m: { from_deg: degrees(card.windFromDeg), mps: round(card.windMps, 1), gust_mps: round(card.gustMps, 1), gust_window_h: card.gustWindowH ?? null },
    wind_750m_above_model_ground: card.aloft ? { from_deg: degrees(card.aloft.fromDeg), mps: round(card.aloft.mps, 1) } : null,
    ...card.lowBandWind ? { wind_low_band_peak: peak(card.lowBandWind) } : {},
    ...card.aloftBandWind ? { wind_climb_band_peak: peak(card.aloftBandWind) } : {},
    lift_top_msl_m: round(card.liftMslM),
    lift_top_above_model_ground_m: round(card.liftAglM),
    ceiling_is_cloudbase: card.cloudBase,
    ...(card.dryTopMslM !== undefined ? { dry_top_msl_m: round(card.dryTopMslM) } : {}),
    climb_mps: round(card.climbMps, 1),
    ...(card.noLift ? { no_lift: true } : {}),
    ...(card.sheared ? { sheared: true } : {}),
    rain_mm_h: round(value(frame, 'precip-rate'), 1),
    rain_window_h: card.precipWindowH ?? null,
    cloud_total_pct: round(value(frame, 'cloud-cover-total')),
    ...reading('cloud_low_pct', round(value(frame, 'cloud-cover-low'))),
    ...reading('cloud_mid_pct', round(value(frame, 'cloud-cover-mid'))),
    ...reading('cloud_high_pct', round(value(frame, 'cloud-cover-high'))),
    ...(cloud.regime ? { cloud_regime: cloud.regime } : {}),
    ...(cloud.capped ? { cloud_capped: true } : {}),
    ...reading('cape_jkg', round(value(frame, 'cape-jkg'))),
    ...reading('bl_convergence_mps', round(value(frame, 'bl-convergence'), 2)),
    ...reading('temp_c', round(value(frame, 'sfc-temp-c'), 1))
  };
}
export type Hour = ReturnType<typeof hourOf>;

/** A band's strongest wind, as the hour lists it. */
const peak = (band: { readonly mps: number; readonly fromDeg: number | null; readonly aglM: number }) =>
  ({ from_deg: degrees(band.fromDeg), mps: round(band.mps, 1), above_model_ground_m: round(band.aglM) });

const hhmm = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/** HH:MM at the place, or null when its zone can't be read. */
export function localTime(ms: number, timeZone: string): string | null {
  const clock = zoneClock(ms, timeZone);
  return clock ? hhmm(clock.minute) : null;
}

/** YYYY-MM-DDTHH:MM at the place, or null when its zone can't be read. */
export function localDateTime(ms: number, timeZone: string): string | null {
  const clock = zoneClock(ms, timeZone);
  return clock ? `${clock.day}T${hhmm(clock.minute)}` : null;
}

/** YYYY-MM-DDTHH:MMZ, cut to the minute. */
export const utcMinute = (ms: number): string => new Date(ms).toISOString().slice(0, 16) + 'Z';

type SiteDay = ReturnType<typeof siteDay>;

/** Whether a daylight hour `ms` of `light` still has daylight left at `now`: in progress or ahead, before sunset and day end. */
export function daylightHourOpen(light: SiteDay, ms: number, now: number): boolean {
  if (!light.daylight(ms) || ms + HOUR_MS <= now || now >= light.end) return false;
  if (light.sun) return now < light.sun.sunset;
  return now < ms || light.daylight(now);
}

/** Whole UTC hours of `light` that still have daylight left at `now`, independent of which models answered. */
export function remainingDaylightHours(light: SiteDay, now: number): number[] {
  if (now >= light.end || (light.sun && now >= light.sun.sunset)) return [];
  const hours: number[] = [];
  const from = Math.max(Math.ceil((light.sun?.sunrise ?? light.start) / HOUR_MS) * HOUR_MS, Math.floor(now / HOUR_MS) * HOUR_MS);
  const to = light.sun ? Math.min(light.end, light.sun.sunset + 1) : light.end;
  for (let ms = from; ms < to; ms += HOUR_MS) if (daylightHourOpen(light, ms, now)) hours.push(ms);
  return hours;
}

/** `items` cut into runs where each follows the one before (`joined`), in order. */
export function consecutive<T>(items: readonly T[], joined: (before: T, item: T) => boolean): T[][] {
  const runs: T[][] = [];
  for (const item of items) { const last = runs.at(-1); if (last && joined(last.at(-1)!, item)) last.push(item); else runs.push([item]); }
  return runs;
}

/** What the hour's launch check needs: a catalogued launch, or a place with a height at most. */
export type LaunchSite = Pick<Site, 'wind' | 'windEstimated' | 'altitude'> & { readonly name?: string };
interface JudgeOptions {
  readonly timeZone: string;
  readonly now: number;
  /** The hour is on the hourly map; an outlook point has fewer checks. */
  readonly mapped: boolean;
  readonly rules: Rules;
  /** Without a known facing the launch is judged as one that takes any wind: its strength still counts. */
  readonly launch: LaunchSite;
  /** The model's 10 m wind may not be the launch's. */
  readonly uncertain: boolean;
}

/**
 * One hour at a launch: `point`'s hour, the launch fit, and every reason the hour does not count, in order (none: it counts towards a window; `out` is the first).
 * The launch fit gives its first reason only. `aloft` replaces the profile's 750 m wind where the caller has read it.
 */
export function judgeHour({ frame, aloft: given }: { readonly frame: PointFrame; readonly aloft?: { readonly mps: number; readonly fromDeg: number } | null }, build: PinnedBuild, { timeZone, now, mapped, rules, launch, uncertain }: JudgeOptions) {
  const card = pointCardValues(frame, build, given === undefined ? undefined : { aloft: given }), hour = hourOf(frame, build, timeZone, mapped, now, card);
  const aloft = card.aloft ?? null, faced = launch.wind !== undefined && launch.wind !== 0, site = faced ? launch : { wind: ALL_GOOD };
  const ground = card.windMps !== null && card.windFromDeg !== null ? { mps: card.windMps, fromDeg: card.windFromDeg } : null;
  // An outlook hour has neither launch gust nor top of lift: its fit is direction and mean wind alone, and `checked` stays unknown.
  const { fit, reason } = assessLaunchFit(site, ground, aloft, mapped ? card.launchGustKmh : 0);
  // The check calls an estimated facing cross whatever the wind: only a wind off the good sectors comes from the side.
  const fromSide = fit === FIT_CROSS && sectorLevel(site.wind!, Math.round(ground!.fromDeg / OCTANT_DEG) % OCTANTS) !== 2;
  const gusty = mapped && (card.launchGustKmh ?? 0) >= GUST_CROSS_KMH;
  // Calm air still needs the wind aloft read.
  const suits = fromSide ? 'cross' as const : fit === FIT_ON || fit === FIT_CROSS ? reason
    : (reason === 'calm' || reason === 'any-direction') && aloft ? reason : null;
  const liftAboveM = launch.altitude === undefined || card.liftMslM === null ? null : card.liftMslM - launch.altitude;
  const offWind = fit === FIT_OFF || reason === 'light-tailwind' ? LAUNCH_LIMIT[reason] ?? reason : reason === 'estimated' ? 'tailwind' as const : 'unchecked' as const;
  // Weak air has no usable lift, yet cumulus can still stand on the hill: its base is read apart from the lift.
  const { 'surface-lcl-msl': lcl, 'thermal-velocity': thermal } = frame.layers, baseM = cloudBaseM(lcl?.status === 'valid' ? lcl.value : null, thermal?.support ?? 0);
  const climbRead = thermal?.status === 'valid' || thermal?.status === 'no-usable-lift';
  /** No lift is a reading; a lift, or a cumulus base, that was not read is not. */
  const liftUnread = mapped && (!climbRead || !card.noLift && card.liftMslM === null || !!(thermal.support & CLOUD_SUPPORT_MASK) && baseM === null);
  const kmh = (mps: number | null | undefined) => mps == null ? null : mps * KPH_PER_MPS;
  // No climb is a reading only beside a lift that was read.
  const climb = card.climbMps ?? (climbRead && (card.noLift || card.liftMslM !== null) ? 0 : null);
  const readings = { wind: kmh(card.windMps), gust: kmh(card.gustMps), climb };

  const { limits, between } = rules;
  const reasons: Reason[] = [], out = (id: string, kind: Reason['kind']) => { reasons.push({ id, kind }); }, unread = () => { out('unchecked', 'unchecked'); };
  if (hour.checked === 'warning') { if (hour.hazards.length) for (const id of hour.hazards) out(id, 'hazard'); else out('warning', 'hazard'); }
  if (suits === null) { if (offWind === 'unchecked') unread(); else out(offWind, 'launch_fit'); }
  // Wind on the face of a slope is all of this goal: a launch that takes any wind, such as a tow field, or an unknown one, has no face.
  if (rules.goal === 'wind' && site.wind === ALL_GOOD && limits?.wind_from_deg === undefined) out('direction-not-known', 'unchecked');
  if (mapped && hour.checked === 'unknown') unread();
  if (liftUnread) unread();
  if (launch.altitude !== undefined && baseM !== null && baseM <= launch.altitude) out('cloudbase-below-launch', 'height');
  if (rules.goal === 'mellow') for (const id of [...hour.advisories.filter(id => id === 'storm-risk' || id === 'wet'), ...hour.cautions ?? []]) out(id, 'goal');
  else if (rules.goal === 'soaring') {
    // A hazard hour has no stars by rule: with every input read that is no unread check, yet the hour stays out where `compare` sets its wind hazard aside.
    if (hour.stars === null) out(hour.checked === 'warning' && !hour.missing_checks.length ? NO_STARS : 'unchecked', 'unchecked');
    else if (!hour.stars || mapped && card.noLift) out('no-soarable-lift', 'goal');
    if (liftAboveM !== null && liftAboveM <= 0) out('lift-below-launch', 'height');
  }
  const over = (about: 'wind' | 'gust' | 'climb', own: boolean) => { if (own) out(`over-your-${about}`, 'limit'); else out('above-mellow-limits', 'goal'); };
  if (limits?.min_wind_kmh !== undefined) { if (readings.wind === null) unread(); else if (readings.wind < limits.min_wind_kmh) out('under-your-wind', 'limit'); }
  for (const limit of ceilings(rules)) {
    // Mellow takes the mean wind where no gust was read; a pilot's own number takes nothing it did not read.
    const read = readings[limit.about] ?? (limit.own ? null : limit.about === 'gust' ? readings.wind : limit.about === 'climb' ? 0 : null);
    if (read === null) { unread(); continue; }
    if (limit.over(read)) over(limit.about, limit.own);
    // Where the launch stands clear of the model's ground, the wind 750 m up may be the launch's, and no gust is below the mean wind.
    if (uncertain && (limit.about === 'wind' || limit.about === 'gust' && limit.own)) { if (!aloft) unread(); else if (limit.over(aloft.mps * KPH_PER_MPS)) { if (limit.own) out(`wind-aloft-over-your-${limit.about}`, 'limit'); else over('wind', false); } }
  }
  if (limits?.min_lift_above_launch_m !== undefined) {
    if (card.noLift) out('lift-under-your-minimum', 'limit');
    else if (liftAboveM === null) unread();
    else if (liftAboveM < limits.min_lift_above_launch_m) out('lift-under-your-minimum', 'limit');
  }
  if (limits?.wind_from_deg !== undefined && limits.wind_to_deg !== undefined) {
    if (!ground) unread();
    // Calm air has no direction to speak of.
    else if (ground.mps >= CALM_MPS && turn(limits.wind_from_deg, ground.fromDeg) > turn(limits.wind_from_deg, limits.wind_to_deg)) out('wind-outside-your-directions', 'limit');
  }
  const inHours = !between || hour.local_time !== null && hour.local_time >= between.from && hour.local_time < between.to;
  if (!inHours) out('outside-your-hours', 'limit');
  return { hour, ms: Date.parse(frame.validTime), validTime: frame.validTime, suits, launchFit: faced || suits === null ? suits : 'not_checked' as const, crossing: fit === FIT_CROSS || gusty, fromSide, gusty, reasons, out: reasons[0]?.id ?? null, inHours, readings, liftAboveM, gustRawKmh: card.launchGustKmh,
    baseAboveM: launch.altitude === undefined || baseM === null ? null : baseM - launch.altitude, visibilityM: surfaceVisibilityM(frame.layers.visibility),
    /** An outlook hour counts without its climb and top of lift, so it says when they were not read. */
    unread: mapped || card.noLift ? [] : [...climb === null ? ['climb'] : [], ...card.liftMslM === null ? ['lift-top'] : []] };
}
export type JudgedHour = ReturnType<typeof judgeHour>;
/** Degrees clockwise from `from` to `to`. */
const turn = (from: number, to: number) => ((to - from) % 360 + 360) % 360;
/** A judged hour that can't open a window for one more reason. */
const withReason = (hour: JudgedHour, reason: Reason): JudgedHour => ({ ...hour, reasons: [...hour.reasons, reason], out: hour.out ?? reason.id });

const most = (values: readonly (number | null | undefined)[]) => values.reduce<number | null>((best, value) => value != null && (best === null || value > best) ? value : best, null);
const least = (values: readonly (number | null)[]) => { const read = values.filter(value => value !== null); return read.length ? Math.min(...read) : null; };
const foggy = ({ visibilityM }: JudgedHour) => visibilityM !== null && visibilityM < FOG_M;
type Visibility = Pick<JudgedHour, 'visibilityM'>;
export const lowVisibility = ({ visibilityM }: Visibility) => visibilityM !== null && visibilityM < LOW_VISIBILITY_M;
export function minVisibility(hours: readonly Visibility[]) {
  const visibility = least(hours.map(hour => hour.visibilityM));
  return visibility !== null && visibility < LOW_VISIBILITY_M ? { min_visibility_m: floor10(visibility) } : {};
}
const union = <T>(hours: readonly Hour[], pick: (hour: Hour) => readonly T[] | undefined) => [...new Set(hours.flatMap(hour => pick(hour) ?? []))];

interface WindowOptions {
  readonly rules: Rules;
  readonly uncertain: boolean;
  /** An hourly map day; outlook points each stand alone. */
  readonly mapped: boolean;
  /** The last mapped hour, when the daylight goes on after it: a window that reaches it is cut there. */
  readonly cutMs?: number | null;
}

/** A run of usable hours, as one fact each, and its place in the ranking. */
function windowOf(hours: readonly JudgedHour[], before: JudgedHour | undefined, after: JudgedHour | undefined, { uncertain, rules, mapped }: WindowOptions, cut: boolean) {
  const mellow = rules.goal === 'mellow', soaring = rules.goal === 'soaring', mostWind = Math.max(rules.limits?.max_wind_kmh ?? MELLOW.wind, 0.1);
  const facts = hours.map(({ hour }) => hour), seeing = hours.filter(hour => !foggy(hour)), ranked = seeing.length ? seeing : hours;
  const stars = ranked.map(({ hour }) => hour.stars ?? 0).sort((a, b) => b - a);
  // Mellow wants the least gust, wind the steadiest air; an hour whose gust was not read comes last.
  const unrest = ({ hour: { wind_10m: { mps, gust_mps: gust } } }: JudgedHour) => mellow ? gust ?? mps ?? Infinity : gust === null || mps === null ? Infinity : (gust - mps) / Math.max(mps, 0.1);
  const best = ranked.reduce((a, b) => (!soaring ? unrest(b) < unrest(a) : ((b.hour.stars ?? 0) - (a.hour.stars ?? 0) || (b.hour.climb_mps ?? 0) - (a.hour.climb_mps ?? 0)) > 0) ? b : a);
  const at = (keep: (hour: JudgedHour) => boolean) => hours.filter(keep).flatMap(({ hour }) => hour.local_time ?? []), seen = minVisibility(hours);
  const rated = facts.some(hour => hour.stars !== null);
  const cautions = union(facts, hour => hour.cautions), advisories = union(facts, hour => hour.advisories), lowCloud = facts.some(hour => hour.low_cloud);
  const wind = most(facts.map(hour => hour.wind_10m.mps)), liftAboveM = most(hours.map(hour => hour.liftAboveM)), baseAboveM = least(hours.map(hour => hour.baseAboveM));
  const demerits = [best.crossing || hours.filter(hour => hour.crossing).length * 2 >= hours.length, uncertain, cautions.length > 0, advisories.length > 0, lowCloud, hours.some(lowVisibility), before?.hour.checked === 'warning' || after?.hour.checked === 'warning',
    // Only thermal soaring needs lift; the rest needs room under the cloud.
    (soaring ? liftAboveM : baseAboveM) !== null && (soaring ? liftAboveM : baseAboveM)! < LOW_LIFT_M].filter(Boolean).length * WINDOW_RANK.penalty;
  return {
    score: (!soaring ? Math.min(seeing.length, WINDOW_RANK.maxClearHours) * WINDOW_RANK.perClearHour + (mellow ? 1 - (wind ?? 0) * KPH_PER_MPS / mostWind : Math.max(0, 1 - unrest(best))) : mapped ? (stars[0]! + (stars[1] ?? 0)) / 2 : stars[0]!) - demerits,
    ms: best.ms, validTime: best.validTime, hours: hours.length,
    shown: mapped ? {
      from: facts[0]!.local_time, to: facts.at(-1)!.local_time, hours: hours.length, best_hour: best.hour.local_time, stars: rated ? stars[0]! : null, launch_fit: best.launchFit, cross_hours: at(hour => hour.fromSide), gusty_hours: at(hour => hour.gusty),
      wind_10m: { from_deg: best.hour.wind_10m.from_deg, max_mps: wind, max_gust_mps: most(facts.map(hour => hour.wind_10m.gust_mps)) },
      max_wind_750m_mps: most(facts.map(hour => hour.wind_750m_above_model_ground?.mps)),
      max_climb_mps: most(facts.map(hour => hour.climb_mps)),
      max_lift_top_msl_m: most(facts.map(hour => hour.lift_top_msl_m)), max_lift_above_launch_m: round(liftAboveM), min_cloudbase_above_launch_m: round(baseAboveM),
      cautions, advisories, ...(lowCloud ? { low_cloud: true } : {}), ...seen,
      ...(before?.out ? { hour_before: before.out } : {}), ...(cut ? { hour_after: CUT } : after?.out ? { hour_after: after.out } : {})
    } : {
      // Three-hourly outlook points make no window: the best one stands for the day.
      local_time: best.hour.local_time, stars: rated ? wholeStars(stars[0]!) : null, launch_fit: best.launchFit, wind_10m: { from_deg: best.hour.wind_10m.from_deg, mps: best.hour.wind_10m.mps },
      cautions, advisories, ...(lowCloud ? { low_cloud: true } : {}), ...seen, missing_checks: [...best.hour.missing_checks, ...best.unread]
    }
  };
}

/** `hours` in runs of consecutive usable ones, as first and last index. Points that are not hourly each stand alone. */
function runsOf(hours: readonly JudgedHour[], hourly = true): (readonly [first: number, last: number])[] {
  const runs: (readonly [number, number])[] = [];
  for (let from = 0, to = 0; from < hours.length; from = to + 1) {
    to = from;
    if (hours[from]!.out !== null) continue;
    while (hourly && hours[to + 1]?.out === null && hours[to + 1]!.ms - hours[to]!.ms <= HOUR_MS) to++;
    runs.push([from, to]);
  }
  return runs;
}

/** What keeps a pilot on the ground at launch, and not one already up. Wind and gusts over a limit do end a flight: it still has to land. */
const GROUNDING: ReadonlySet<string> = new Set(['tailwind', 'light-tailwind', 'wind-aloft-from-behind', 'wind-aloft-over-launch-limit', 'under-your-wind', 'wind-outside-your-directions']);
const ending = ({ reasons }: JudgedHour) => reasons.find(({ id }) => !GROUNDING.has(id))?.id;

/**
 * The hours a flight from the window `from`-`until` could stay up, whatever the wind does at launch meanwhile. At 1 star a climb only matches the sink: a day scores by what is above that.
 * Good hours count once the pilot can reach them: from the window or the hour after it, then over one weak hour at a time.
 */
function xcRun(hours: readonly JudgedHour[], from: number, until: number, cutMs: number | null | undefined) {
  let to = from;
  while (hours[to + 1] && hours[to + 1]!.ms - hours[to]!.ms <= HOUR_MS && ending(hours[to + 1]!) === undefined) to++;
  const run = hours.slice(from, to + 1), next = hours[to + 1], good: JudgedHour[] = [];
  let reach = hours[until]!.ms + HOUR_MS;
  for (const hour of run) if ((hour.hour.stars ?? 0) > 1 && !foggy(hour) && hour.ms <= reach) { good.push(hour); reach = Math.max(reach, hour.ms + XC_BRIDGE_HOURS * HOUR_MS); }
  const climbs = (good.length ? good : run).flatMap(({ hour }) => hour.climb_mps ?? []).sort((a, b) => a - b), aloft = ({ hour }: JudgedHour) => hour.wind_750m_above_model_ground?.mps ?? -1;
  const windiest = run.reduce((a, b) => aloft(b) > aloft(a) ? b : a), spread = run.flatMap(({ hour }) => hour.cloud_regime === 'OD' ? hour.local_time ?? [] : []);
  return {
    score: round(good.reduce((sum, { hour }) => sum + hour.stars! - 1, 0), 1)!,
    start: run[0]!.hour.local_time, end: run.at(-1)!.hour.local_time,
    ...(good.length ? { good: { from: good[0]!.hour.local_time, to: good.at(-1)!.hour.local_time, hours: good.length } } : {}),
    median_climb_mps: climbs.length ? climbs[climbs.length >> 1]! : null,
    max_lift_above_launch_m: round(most(run.map(({ liftAboveM }) => liftAboveM))),
    ...(aloft(windiest) < 0 ? {} : { max_wind_750m: { mps: aloft(windiest), at: windiest.hour.local_time } }),
    ...(spread.length ? { od_hours: spread } : {}),
    ended_by: hours[to]!.ms === cutMs ? CUT : !next ? 'daylight' : ending(next) ?? 'unchecked'
  };
}
export type XcRun = ReturnType<typeof xcRun>;
/** Days from the best cross-country one down. Only days of one model compare, and one cut off by the end of the hourly map may be better than it reads. */
export function daysRanked(days: readonly { readonly date: string; readonly model: string; readonly xc: XcRun | undefined }[]) {
  const count = (model: string) => days.filter(day => day.model === model).length, model = days.reduce<string | undefined>((best, day) => best === undefined || count(day.model) > count(best) ? day.model : best, undefined);
  const ranked = days.flatMap(day => day.model === model && day.xc?.score && day.xc.ended_by !== CUT ? [{ date: day.date, xc: day.xc }] : [])
    .sort((a, b) => b.xc.score - a.xc.score || (b.xc.good?.hours ?? 0) - (a.xc.good?.hours ?? 0));
  return days.length > 1 && ranked.length ? { days_ranked: ranked.map(({ date }) => date) } : {};
}

/** A forecast hour to judge: its frame, and the wind 750 m up where the caller read it apart. */
type DayHour = Parameters<typeof judgeHour>[0];
interface DayOptions extends Omit<JudgeOptions, 'mapped'> {
  readonly light: SiteDay;
  /** The day is on the hourly map. */
  readonly mapped: boolean;
  /** The day's last hour on the hourly map; read only on a map day. */
  readonly lastMappedMs: number;
}
/**
 * One day at one launch as `point` and `find` judge it, with its windows: none once its daylight is over, else each hour `hoursOf` gives
 * for the daylight hours still open, through `judgeHour`. On a map day a three-hourly point past the hourly map opens no window, yet its hazards stay listed.
 */
export function judgeDay(hoursOf: (open: (ms: number) => boolean) => readonly DayHour[], build: PinnedBuild, { light, mapped, lastMappedMs, ...judging }: DayOptions) {
  const over = !remainingDaylightHours(light, judging.now).length;
  const judged = over ? [] : hoursOf(ms => daylightHourOpen(light, ms, judging.now)).map(read => {
    const tail = mapped && Date.parse(read.frame.validTime) > lastMappedMs, hour = judgeHour(read, build, { ...judging, mapped: mapped && !tail });
    return tail ? withReason(hour, { id: 'unchecked', kind: 'unchecked' }) : hour;
  });
  const windows = dayWindows(judged, { rules: judging.rules, uncertain: judging.uncertain, mapped, cutMs: mapped && light.daylight(lastMappedMs + HOUR_MS) ? lastMappedMs : null });
  return { over, judged, windows };
}

/** Each id `pick` gives any of `hours`, with the local times of the hours that have it. */
export const hoursById = (hours: readonly Hour[], pick: (hour: Hour) => readonly string[] | undefined) =>
  Object.fromEntries(union(hours, pick).map(id => [id, hours.flatMap(hour => pick(hour)?.includes(id) ? hour.local_time ?? [] : [])]));

/** The windows of one day, best first. `hours` are the day's daylight hours not yet over, in order. */
const dayWindows = (hours: readonly JudgedHour[], options: WindowOptions) =>
  runsOf(hours, options.mapped).map(([from, to]) => {
    const window = windowOf(hours.slice(from, to + 1), hours[from - 1], hours[to + 1], options, hours[to]!.ms === options.cutMs), xc = options.rules.xc && options.mapped ? xcRun(hours, from, to, options.cutMs) : undefined;
    return { ...window, ...(xc ? { score: xc.score, hours: xc.good?.hours ?? 0 } : {}), xc };
  })
    .sort((a, b) => b.score - a.score || b.hours - a.hours);

/** What kept a launch out: the cause of most of the asked hours from 11:00 to 17:00, or of those left. */
export function cause(all: readonly JudgedHour[], over: boolean): string {
  const hours = all.filter(hour => hour.inHours);
  if (all.length && !hours.length) return 'no-forecast-in-your-hours';
  const midday = hours.filter(({ hour }) => (hour.local_time ?? '') >= '11:00' && (hour.local_time ?? '') <= '17:00'), counts = new Map<string, number>();
  for (const { out } of midday.length ? midday : hours) if (out) counts.set(out, (counts.get(out) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? (over ? 'no-daylight-left' : 'unchecked');
}

const shortfall = (wind: number, least: number) => wind < least ? least / Math.max(wind, 0.1) : 0;
/** How far an hour is past the wind, gust and climb it may have, or short of the wind it needs: its worst share of one. */
const strain = ({ readings }: JudgedHour, rules: Rules) => Math.max(shortfall(readings.wind ?? 0, rules.limits?.min_wind_kmh ?? 0), ...ceilings(rules).map(({ about, max }) => (readings[about] ?? (about === 'wind' ? Infinity : 0)) / Math.max(max, 0.1)));
const onlyLimits = ({ reasons }: JudgedHour) => reasons.every(({ kind }) => kind === 'limit');
/** How near an hour without a window is to one: no hazard, then wind that suits, then one that only a limit of the pilot's keeps out, then the nearest to the wind, gust and climb asked for, then stars and the least gust. */
export const nearness = (a: JudgedHour, b: JudgedHour, rules: Rules) => Number(a.hour.checked === 'warning') - Number(b.hour.checked === 'warning') || Number(a.suits === null) - Number(b.suits === null)
  || (rules.limits ? Number(onlyLimits(b)) - Number(onlyLimits(a)) : 0)
  || (rules.goal !== 'soaring' || rules.limits && (ceilings(rules).length || rules.limits.min_wind_kmh !== undefined) ? strain(a, rules) - strain(b, rules) : 0)
  || (rules.goal !== 'soaring' ? 0 : (b.hour.stars ?? 0) - (a.hour.stars ?? 0) || (a.hour.wind_10m.gust_mps ?? Infinity) - (b.hour.wind_10m.gust_mps ?? Infinity));

/** The pilot's own limits and hours, as applied. */
export const applied = ({ limits, between }: Pick<Rules, 'limits' | 'between'>) => limits || between ? { applied: { ...(limits ? { limits } : {}), ...(between ? { between } : {}) } } : {};
