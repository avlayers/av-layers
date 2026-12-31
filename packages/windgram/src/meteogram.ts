// The Meteogram: the day view's days at the point as pilots know them from meteoblue and yr. Weather symbols head each
// hour (or every few, as width allows); below, the temperature curve over precipitation bars, cloud drawn at its heights,
// and the wind and gust curves with wind barbs. Nights are shaded; hours not loaded yet are hatched,
// and so is the foot of hours whose rain the model did not give.

import { PRECIP_DRY_LIGHTNING } from '@av/contracts/weather';
import { HOUR_MS } from '@av/contracts/time';
import { STORM_BOLT_RAIN_MM_H } from '@av/soaring/parameters';
import { ISA } from '@av/thermodynamics/constants';
import { air as airMath, groundAir } from '@av/air';
import { levelsFrom } from '@av/feed/hour';
import { assessHour, baseUnitSystem, formatNumber, resolvedWindUnit, type HourAssessment, type PinnedBuild, type PointFrame } from '@av/client';
import type { PublishedForecastHour, SiteForecast } from './internal-meteo.ts';
import { localInstantMs } from './internal-meteo.ts';
import { KPH_PER_MPS, displayedGustSpeed, formatPrecipitation, KNOTS_PER_MPS } from '@av/contracts/units';
import { barbGeometry } from './wind-barb.ts';
import { CLOUD_SUPPORT_MASK, SUPPORT_OVERDEVELOPED } from '@av/contracts/layers';
import { classifySky, classifySlotSky, hasWarmMeltingLayerAloft, LOW_CLOUD_TOP_AGL_M, RAIN_MIN_MM, SKY_LABELS, skySymbolMarkup, type Sky, type SkySampleInput } from './sky.ts';
import { keyChip, keyGroup, windTierChips, windTitle, type KeyChart } from './key-markup.ts';
import type { WindgramCloudLayerSummary } from './scene-types.ts';
import { analyzeHourCloudLayers, CLEAR_SKY_MAX_PERCENT, HIGH_INSTABILITY_CAPE_JKG, highCloudBaseM } from './windgram-clouds.ts';
import { effectiveHourGroundM } from './windgram-climb.ts';
import { compass16, convertQuantity, finiteScalar, formatGust, precipIntervalDetail, roundedElevationLabel, surfaceGustMps, svgNumber as fmt, unitLabel, type DisplayUnits } from './windgram-format.ts';
import { barbShapeMarkup } from './windgram-glyphs.ts';
import { escapeMarkup as escape } from './windgram-markup.ts';
import { hourSampling } from './windgram-sampling.ts';
import type { WindgramTheme } from './windgram-theme.ts';
import { windgramClock, formatWindgramHourLabel, hourSteps } from './windgram-time-axis.ts';
import { windBarbTierClass } from './windgram-wind-tiers.ts';
import './styles/windgram-chart.css';
import './styles/windgram-meteogram.css';

/**
 * Pairs the items of two neighbouring hours one to one by their overlap in height (`span`: low and high end), most overlap
 * first, never crossing (by the high end); `may` rules out pairs.
 */
function pairByOverlap<T>(a: readonly T[], b: readonly T[], span: (item: T) => readonly [number, number], may = (_p: T, _q: T) => true): (readonly [T, T])[] {
  const pairs = a.flatMap(p => b.map(q => [p, q, Math.min(span(p)[1], span(q)[1]) - Math.max(span(p)[0], span(q)[0])] as const))
    .filter(([p, q, v]) => v > 0 && may(p, q)).sort((x, y) => y[2] - x[2]);
  const taken: (readonly [T, T])[] = [];
  for (const [p, q] of pairs) if (!taken.some(([s, o]) => s === p || o === q || (span(s)[1] - span(p)[1]) * (span(o)[1] - span(q)[1]) < 0)) taken.push([p, q]);
  return taken;
}

/** Least model high cover drawn. */
const HIGH_STREAK_PERCENT = 10;
/** Room the panel leaves over the base of the model's high band, m: display room only, so the band reads; no claimed depth. */
const HIGH_SHOWN_M = 1000;

type Daylight = { readonly sunrise: number; readonly sunset: number } | null;

export interface MeteogramInput {
  /** The forecast hours in time order, including scheduled placeholders. */
  readonly hours: readonly PublishedForecastHour[];
  readonly loading?: boolean;
  /** Every hour the chart spans (validAt, in order), loaded or not: it fixes the time axis. */
  readonly axis: readonly string[];
  /** The spanned local days (YYYY-MM-DD) and their sun times. */
  readonly days: readonly { readonly key: string; readonly daylight: Daylight }[];
  readonly timeZone: string;
  readonly width: number;
  readonly height: number;
  readonly system: DisplayUnits;
  readonly theme: WindgramTheme;
  /** Barbs' feathers sit on the left of the staff south of the equator. */
  readonly southernHemisphere: boolean;
  /** The hour's loaded point frame and its build: its assessment (`assessHour`) names a storm. */
  readonly frame: (validAt: string) => PointFrame | undefined;
  readonly build: PinnedBuild;
  /** Prefixes the SVG's ids, unique per document. */
  readonly idPrefix: string;
  /** Multiplies source CAPE before comparing against `HIGH_INSTABILITY_CAPE_JKG` (1.5 for mixed-layer CAPE, 1 otherwise). */
  readonly capeFactor?: number;
  /** Height of the launch, m MSL, at which the air temperature and dew point are printed, as in the Windgram; else the ground here. */
  readonly siteM?: number | null;
}

export interface Meteogram {
  readonly svg: string;
  /** The drawn hours (validAt, in order): the keys and clicks step through these. */
  readonly hours: readonly string[];
  /** The drawn hour nearest `x` (SVG px), or null outside the plot. */
  hourAt(x: number): string | null;
  /** The cursor, its values and the hour axis for the hour (validAt), or the axis alone: the `[data-mg-cursor]` group's markup. */
  cursor(validAt: string | null, hollow?: boolean): string;
  /** The hour's values in words, for the screen reader. */
  readout(validAt: string): string;
}

/** Weather symbols keep at least this far apart, px, so they draw at about 0.8 of full size or more (a phone day steps
 * them every 2 h rather than shrink them; only a chart too narrow for 6-hourly ones at that size goes down to half); wind barbs keep BARB_PX apart; the barb staff, px. */
const SYMBOL_PX = 18, BARB_PX = 20, BARB_STAFF = 13;
const CALM_KMH = 5;
/** A day narrower than this shows no hour labels, px. */
const HOUR_LABEL_DAY_PX = 70;

interface Hour {
  readonly validAt: string;
  readonly ms: number;
  readonly a: number;
  readonly b: number;
  readonly rainStep: number;
  readonly gapBefore: boolean;
  readonly hour: PublishedForecastHour | null;
  readonly storm: boolean;
  readonly dryLightning: boolean;
  readonly showery: boolean;
  readonly weatherUnknown: boolean;
  readonly lowCloud: boolean;
  readonly highCloudOnly?: boolean;
  /** High, mid and low cover, %; null where unknown. */
  readonly clouds: readonly [number | null, number | null, number | null];
  /** The profile's cloud layers (heights MSL). */
  readonly layers: readonly WindgramCloudLayerSummary[];
  /** Temperature and dew point 2 m above the site, °C (`siteAir`). */
  readonly air: SiteAir;
}
type Ready = Hour & { readonly hour: PublishedForecastHour };

interface SiteAir {
  readonly temp: number | null;
  readonly dew: number | null;
  /** Where the air was moved from the model's ground to the site: its height, m, and pressure, hPa. Null for the model's own 2 m values. */
  readonly site: { readonly z: number; readonly pressure: number | null } | null;
}
const NO_AIR: SiteAir = { temp: null, dew: null, site: null };
/**
 * The air 2 m above the site at `siteM`, as the Windgram prints it: `groundAir` over the hour's column, its levels decoded
 * as `hourFrom` decodes them. At the model's ground, or without a site or one, the model's 2 m values.
 */
function siteAir({ modelTerrainM: ground, surface, levels, surfacePressureHpa: ps }: PublishedForecastHour, siteM: number | null): SiteAir {
  const { temperatureC: temp, dewPointC: dew, windU: u, windV: v } = surface;
  if (siteM === null || ground === null || siteM === ground) return { temp, dew, site: null };
  const pressure = ps == null || !Number.isFinite(ps) ? null : (ps * airMath.pressureAt(siteM)) / airMath.pressureAt(ground);
  return { ...groundAir({ ground, temp, dew, u, v, levels: levelsFrom(levels, ground) }, siteM), site: { z: siteM, pressure } };
}

export function renderMeteogram(input: MeteogramInput): Meteogram {
  const { width: W, height: H, system, timeZone } = input;
  const compact = W < 520;
  const L = compact ? 30 : 38, R = compact ? 26 : 34;
  const frame = (body: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" class="windgram wg-meteogram" data-wg-theme="${input.theme}" role="img" aria-label="Meteogram" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${body}</svg>`;
  const none: Meteogram = { svg: frame(''), hours: [], hourAt: () => null, cursor: () => '', readout: () => '' };
  const axisMs = input.axis.map(validAt => Date.parse(validAt));
  const sunOf = (d: MeteogramInput['days'][number]) => d.daylight ?? { sunrise: localInstantMs(d.key, 0, timeZone), sunset: localInstantMs(d.key, 24, timeZone) };
  const days = input.days;
  const first = days[0], last = days.at(-1);
  if (!first || !last || !axisMs.length) return none;
  const clip = `${input.idPrefix}-mg-clip`, soft = `${input.idPrefix}-mg-soft`, hatch = `${input.idPrefix}-mg-hatch`, warm = `${input.idPrefix}-mg-warm`, cold = `${input.idPrefix}-mg-cold`;
  const t0 = localInstantMs(first.key, 0, timeZone), t1 = localInstantMs(last.key, 24, timeZone);
  const plotW = Math.max(1, W - L - R), x = (ms: number) => L + (Math.max(t0, Math.min(t1, ms)) - t0) / (t1 - t0) * plotW;

  // Spans come from the axis, so an hour keeps its place before and after it loads.
  const loaded = new Map<string, PublishedForecastHour>();
  let afterMidnight: { ms: number; hour: PublishedForecastHour } | null = null;
  for (const hour of input.hours) {
    if (hour.unsampled) continue;
    loaded.set(hour.validAt, hour);
    const ms = Date.parse(hour.validAt);
    if (ms >= t1 && (!afterMidnight || ms < afterMidnight.ms)) afterMidnight = { ms, hour };
  }
  const { step, gapBefore } = hourSteps(axisMs);
  const hours: Hour[] = input.axis.flatMap((validAt, i) => {
    const ms = axisMs[i]!;
    if (ms < t0 || ms >= t1) return [];
    const back = step(i) !== null && !gapBefore[i] ? step(i) : null, fwd = step(i + 1) !== null && !gapBefore[i + 1] ? step(i + 1) : null;
    const own = Math.min(back ?? fwd ?? HOUR_MS, fwd ?? back ?? HOUR_MS);
    const hour = loaded.get(validAt) ?? null, point = hour ? input.frame(validAt) : undefined;
    const assessed = point ? assessHour(point, input.build) : null;
    const capeFactor = input.capeFactor ?? 1;
    const stormHazard = assessed?.hazards.find((item): item is Extract<typeof item, { id: 'storm' }> => item.id === 'storm');
    return [{
      validAt, ms, gapBefore: gapBefore[i]!, a: Math.max(t0, ms - (back ?? own) / 2), b: Math.min(t1, ms + (fwd ?? own) / 2), rainStep: back ?? own, hour,
      storm: hour ? thundery(hour, assessed, capeFactor) : false,
      dryLightning: stormHazard?.level === PRECIP_DRY_LIGHTNING,
      showery: Boolean(assessed?.hazards.some(item => item.id === 'showers')) || (((hour?.cloudSupport ?? 0) & CLOUD_SUPPORT_MASK) !== 0),
      weatherUnknown: assessed?.rain.state === 'missing' || assessed?.stormLevel.kind === 'unknown',
      lowCloud: assessed?.lowCloud === true,
      ...(hour ? cloudRowsOf(hour) : { clouds: [null, null, null] as const, layers: [] }),
      air: hour ? siteAir(hour, input.siteM ?? hour.fineTerrainM ?? null) : NO_AIR,
    }];
  });
  if (!hours.length) return none;
  const ready = hours.filter((h): h is Ready => h.hour !== null);
  const dayRange = days.map(d => {
    const start = localInstantMs(d.key, 0, timeZone), end = localInstantMs(d.key, 24, timeZone);
    return { key: d.key, start, end, sun: sunOf(d), px: x(end) - x(start) };
  });
  const isDay = (ms: number) => dayRange.some(d => ms >= d.sun.sunrise && ms <= d.sun.sunset);

  // Bands: the day names, the weather symbols, temperature with precipitation, clouds by height, wind with its barbs,
  // hours. The top margin clears the card's buttons, which float over the top right.
  const top = 14, dayH = 14, symH = compact ? 30 : 26, gap = 4, barbH = 30, axisH = 16;
  const flex = Math.max(120, H - top - dayH - symH - gap * 2 - barbH - axisH);
  const tempH = Math.round(flex * 0.44), cloudH = Math.round(flex * 0.28), windH = flex - tempH - cloudH;
  const dayY = top, symY = dayY + dayH, tempY = [symY + symH, symY + symH + tempH] as const;
  const cloudY = [tempY[1] + gap, tempY[1] + gap + cloudH] as const;
  const windY = [cloudY[1] + gap, cloudY[1] + gap + windH] as const, barbY = windY[1], axisY = barbY + barbH;
  const plotTop = tempY[0], plotBottom = windY[1];

  const parts: string[] = [
    `<defs><clipPath id="${clip}"><rect x="${L}" y="0" width="${plotW}" height="${H}"/></clipPath><pattern id="${hatch}" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path class="wg-mg-hatch" d="M0 0V5"/></pattern></defs>`,
    `<rect class="wg-mg-frame" width="${W}" height="${H}" rx="6"/>`,
  ];
  parts.push(`<rect class="wg-mg-plot" x="${L}" y="${plotTop}" width="${plotW}" height="${plotBottom - plotTop}"/>`);
  // Nights, sunset to sunrise, shaded through every panel; day lines and names above.
  let dusk = t0;
  const nights: [number, number][] = [];
  for (const d of dayRange) { if (d.sun.sunrise > dusk) nights.push([dusk, d.sun.sunrise]); dusk = d.sun.sunset; }
  if (t1 > dusk) nights.push([dusk, t1]);
  for (const [a, b] of nights) parts.push(`<rect class="wg-mg-night" x="${fmt(x(a))}" y="${plotTop}" width="${fmt(x(b) - x(a))}" height="${plotBottom - plotTop}"/>`);
  for (const h of hours) if (!h.hour) parts.push(`<rect x="${fmt(x(h.a))}" y="${plotTop}" width="${fmt(x(h.b) - x(h.a))}" height="${plotBottom - plotTop}" fill="url(#${hatch})"/>`);
  const localHour = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' });
  const { weekday, clock, weekdayTime } = windgramClock(timeZone), dayNumber = new Intl.DateTimeFormat('en-US', { timeZone, day: 'numeric' });
  const names = dayRange.map(d => { const noon = d.start + 12 * HOUR_MS, day = weekday.format(noon), n = dayNumber.format(noon); return [`${day} ${n}`, `${/^[ST]/.test(day) ? day.slice(0, 2) : day[0]}${n}`, n]; });
  // Every day takes the name form the narrowest day needs.
  const form = Math.max(...dayRange.map((d, i) => { const f = names[i]!.findIndex(n => n.length * 6 <= d.px - 4); return f < 0 ? 2 : f; }));
  dayRange.forEach((d, i) => {
    if (i) parts.push(`<path class="wg-mg-day" d="M${fmt(x(d.start))} ${dayY}V${plotBottom}"/>`);
    const mid = (Math.max(x(d.start), L) + Math.min(x(d.end), W - R)) / 2;
    parts.push(label(mid, dayY + 10, names[i]![form]!, 'middle', 'wg-mg-head'));
  });

  const barbHours: Ready[] = [];
  // Weather symbols round the clock, hour by hour where the width allows, else every 2, 3 or 6 h on the local clock, else
  // one at each midday; coarser data that misses the clock's marks takes the hour nearest each. Positions come from the whole axis, so they
  // hold while hours load. Each symbol reads the hours its slot holds. Barbs step the same way on their own spacing.
  const pxPerMs = plotW / (t1 - t0);
  const stepOf = (px: number) => [1, 2, 3, 6].find(n => n * HOUR_MS * pxPerMs >= px) ?? 24;
  const clockHour = new Map(hours.map(h => [h, Number(localHour.format(h.ms)) % 24]));
  const marks = (n: number, minPx: number): Hour[] => {
    const out: Hour[] = [], noonOffs: number[] = [];
    let last = -Infinity, lastX = -Infinity;
    for (const h of hours) {
      // An hour stands for a clock mark on it or inside its span (coarse data); picks are spaced by the marks (a clock
      // change's short night still keeps its mark).
      const off = (clockHour.get(h)! + 12) % n, back = (h.ms - h.a) / HOUR_MS, fwd = (h.b - h.ms) / HOUR_MS;
      const mark = off === 0 ? h.ms : off < back ? h.ms - off * HOUR_MS : n - off < fwd ? h.ms + (n - off) * HOUR_MS : null;
      if (mark === null || mark - last < Math.max(0.5, n === 1 ? 0.95 : n - 1.5) * HOUR_MS) continue;
      const noonOff = Math.abs(((clockHour.get(h)! + Math.round((mark - h.ms) / HOUR_MS)) % 24 + 24) % 24 - 12);
      if (x(h.ms) - lastX >= minPx) { out.push(h); noonOffs.push(noonOff); last = mark; lastX = x(h.ms); continue; }
      // Too close to the last pick: keep whichever stands nearer midday.
      if (out.length && noonOff < noonOffs.at(-1)!) {
        out[out.length - 1] = h; noonOffs[noonOffs.length - 1] = noonOff; last = mark; lastX = x(h.ms);
      }
    }
    return out.filter(h => x(h.ms) >= L + 6 && x(h.ms) <= W - R - 6);
  };
  // Too narrow even for 6-hourly symbols at that size: 6-hourly smaller while they stay legible, else one a day.
  const symStep = [1, 2, 3, 6].find(n => n * HOUR_MS * pxPerMs >= SYMBOL_PX) ?? (6 * HOUR_MS * pxPerMs >= 12.5 ? 6 : 24);
  const slotPx = symStep * HOUR_MS * pxPerMs;
  // One size for every symbol: about 21 px wide at scale 1, filling its slot up to 1.25.
  const scale = Math.min(1.25, (slotPx - 2) / 21);
  for (const h of marks(symStep, Math.min(SYMBOL_PX, slotPx - 0.5))) {
    // A once-a-day symbol reads the day's daylight; the rest read their slot (rain is the hour ending at each time, so a
    // slot takes the hours ending after its start, up to its end).
    const day = symStep === 24 ? dayRange.find(d => h.ms >= d.start && h.ms < d.end) : undefined;
    const half = Math.max(symStep * HOUR_MS, h.b - h.a) / 2;
    const inSlot = hours.filter(o => day ? o.ms >= day.sun.sunrise && o.ms <= day.sun.sunset : o.ms > h.ms - half && o.ms <= h.ms + half);
    const sky = slotSky(inSlot);
    if (sky) parts.push(symbol(sky, isDay(h.ms), x(h.ms), symY + symH / 2, scale));
  }
  for (const h of marks(stepOf(BARB_PX), BARB_PX)) if (h.hour) barbHours.push(h as Ready);

  // Temperature: a curve, red above freezing and blue below, each day's high and low named; precipitation bars on
  // the right-hand axis.
  const temp = (c: number | null) => convertQuantity(c, 'temperature', system);
  const tValues = ready.flatMap(h => [temp(h.air.temp), temp(h.air.dew)].filter((t): t is number => t !== null));
  const freezing = temp(0)!;
  const tLow = tValues.length ? Math.min(...tValues) : freezing, tHigh = tValues.length ? Math.max(...tValues) : freezing + 10;
  const tStep = [2, 5, 10, 20].find(s => (tempH - 12) / ((tHigh - tLow) / s + 2) >= 18) ?? 20;
  const tFloor = Math.floor(tLow / tStep) * tStep, tMin = tLow - tFloor < tStep * 0.3 ? tFloor - tStep : tFloor, tCeil = Math.ceil(tHigh / tStep) * tStep, tMax = tCeil - tHigh < tStep * 0.3 ? tCeil + tStep : tCeil;
  const ty = (v: number) => tempY[1] - 2 - (v - tMin) / (tMax - tMin) * (tempH - 4);
  for (let v = tMin; v <= tMax; v += tStep) {
    parts.push(`<path class="wg-grid wg-mg-grid" d="M${L} ${fmt(ty(v))}H${W - R}"/>`);
    if (ty(v) > tempY[0] + 12 && ty(v) < tempY[1] - 4) parts.push(label(L - 3, ty(v) + 3, `${formatNumber(v)}°`, 'end'));
  }
  parts.push(label(L - 3, tempY[0] + 8, unitLabel('temperature', system), 'end', 'wg-mg-unit'));
  // Precipitation is the mean over the interval ending at each valid time; the first hour of the next day covers the
  // stretch before midnight.
  // A window shorter than the step leaves the hours before it unread (ICON-CH2 after hour 72): they are hatched, not dry.
  const rainBars: { lo: number; hi: number; p: number }[] = [], unread: [number, number][] = [];
  const pushRain = (start: number, end: number, step: number, p: number | null) => {
    if (end - start < step && end - step < t1 && start > t0) unread.push([Math.max(t0, end - step), Math.min(t1, start)]);
    const rate = finiteScalar(p);
    if (rate === null || rate < RAIN_MIN_MM || end <= t0 || start >= t1) return;
    rainBars.push({ lo: Math.max(t0, start), hi: Math.min(t1, end), p: rate });
  };
  const windowMs = (w: number | null | undefined) => w != null && Number.isFinite(w) && w > 0 ? w * HOUR_MS : null;
  for (const h of ready) {
    const w = h.hour.precipWindowH;
    if (w === 0) pushRain(h.a, h.b, 0, h.hour.surface.precipitationMmHr);
    else pushRain(h.ms - (windowMs(w) ?? h.rainStep), h.ms, h.gapBefore ? 0 : h.rainStep, h.hour.surface.precipitationMmHr);
  }
  if (afterMidnight && afterMidnight.hour.precipWindowH !== 0) {
    const lastHour = hours.at(-1)!;
    const gap = afterMidnight.ms - lastHour.ms;
    const fallback = gap > 0 && gap <= 3 * HOUR_MS && gap <= 1.5 * Math.max(lastHour.rainStep, HOUR_MS) ? gap : lastHour.rainStep;
    pushRain(afterMidnight.ms - (windowMs(afterMidnight.hour.precipWindowH) ?? fallback), afterMidnight.ms, fallback, afterMidnight.hour.surface.precipitationMmHr);
  }
  const unreadH = Math.min(8, tempH * 0.15);
  for (const [a, b] of unread) parts.push(`<rect class="wg-mg-unread" x="${fmt(x(a))}" y="${fmt(tempY[1] - unreadH)}" width="${fmt(x(b) - x(a))}" height="${fmt(unreadH)}" fill="url(#${hatch})"/>`);
  const rain = (mm: number) => convertQuantity(mm, 'rainRate', system)!;
  const rainMax = Math.max(0, ...rainBars.map(bar => bar.p));
  const rainTop = baseUnitSystem(system) === 'imperial' ? Math.max(0.1, Math.ceil(rain(rainMax) * 20) / 20) : Math.max(2, Math.ceil(rainMax));
  const ry = (v: number) => tempY[1] - Math.min(1, v / rainTop) * (tempH * 0.6);
  for (const bar of rainBars) {
    const a = x(bar.lo), w = x(bar.hi) - a, pad = Math.min(0.8, w * 0.12);
    parts.push(`<rect class="wg-mg-rain" x="${fmt(a + pad)}" y="${fmt(ry(rain(bar.p)))}" width="${fmt(Math.max(0.6, w - 2 * pad))}" height="${fmt(tempY[1] - ry(rain(bar.p)))}"/>`);
  }
  if (rainMax >= RAIN_MIN_MM) {
    parts.push(label(W - R + 3, ry(rainTop) + 3, formatNumber(rainTop, baseUnitSystem(system) === 'imperial' ? 2 : 0), 'start', 'wg-mg-rain-label'));
    parts.push(label(W - R + 3, tempY[1] - 1, unitLabel('rainRate', system), 'start', 'wg-mg-rain-label wg-mg-unit'));
  }
  if (freezing > tMin && freezing < tMax) parts.push(`<path class="wg-mg-freezing" d="M${L} ${fmt(ty(freezing))}H${W - R}"/>`);
  const series = (value: (h: Ready) => number | null, y: (v: number) => number) => hours.flatMap((h, i) => {
    const v = h.hour ? value(h as Ready) : null, cut = i > 0 && h.gapBefore ? [null] : [];
    return [...cut, v === null ? null : [x(h.ms), y(v)] as [number, number]];
  });
  const tempPath = path(series(h => temp(h.air.temp), ty)), freezeY = Math.min(tempY[1], Math.max(tempY[0], ty(freezing)));
  parts.push(`<clipPath id="${warm}"><rect x="${L}" y="${tempY[0]}" width="${plotW}" height="${fmt(freezeY - tempY[0])}"/></clipPath><clipPath id="${cold}"><rect x="${L}" y="${fmt(freezeY)}" width="${plotW}" height="${fmt(tempY[1] - freezeY)}"/></clipPath>`);
  // Dew point dashed under the temperature; sea-level pressure as a thin line on its own scale, its last value named.
  if (ready.some(h => h.air.dew !== null)) parts.push(`<path class="wg-mg-dew" d="${path(series(h => temp(h.air.dew), ty))}"/>`);
  const pValues = ready.flatMap(h => { const p = seaLevelHpa(h.hour); return p === null ? [] : [p]; });
  const pLow = Math.min(...pValues), pHigh = Math.max(...pValues), pMid = (pLow + pHigh) / 2, pSpan = Math.max(12, pHigh - pLow);
  const py = (v: number) => tempY[0] + tempH * 0.5 - (v - pMid) / pSpan * tempH * 0.6;
  if (pValues.length) parts.push(`<path class="wg-mg-pressure" d="${path(series(h => seaLevelHpa(h.hour), py))}"/>`);
  parts.push(`<path class="wg-mg-temp" clip-path="url(#${warm})" d="${tempPath}"/>`, `<path class="wg-mg-temp is-cold" clip-path="url(#${cold})" d="${tempPath}"/>`);
  // Each day's high and low; of two that would touch (a high at midnight and the next day's early one), the more extreme.
  const named: { x: number; y: number; hw: number; t: number }[] = [];
  const extremes = (pick: (a: number, b: number) => boolean, dy: number, className: string) => {
    const picked: Ready[] = [];
    for (const d of dayRange) {
      const inDay = ready.filter(h => h.ms >= d.start && h.ms < d.end && h.air.temp !== null);
      if (!inDay.length || d.px < 34) continue;
      const best = inDay.reduce((m, h) => pick(h.air.temp!, m.air.temp!) ? h : m), prev = picked.at(-1);
      if (!prev || x(best.ms) - x(prev.ms) > 22) picked.push(best);
      else if (pick(best.air.temp!, prev.air.temp!)) picked[picked.length - 1] = best;
    }
    for (const h of picked) {
      const t = temp(h.air.temp)!;
      const lx = Math.min(Math.max(x(h.ms), L + 8), W - R - 8), ly = Math.min(Math.max(ty(t) + dy, tempY[0] + 9), tempY[1] - 2);
      named.push({ x: lx, y: ly - 3.5, hw: `${formatNumber(Math.round(t))}°`.length * 2.7, t: Math.round(t) });
      parts.push(label(lx, ly, `${formatNumber(Math.round(t))}°`, 'middle', className));
    }
  };
  extremes((a, b) => a > b, -5, 'wg-mg-high');
  extremes((a, b) => a < b, 11, 'wg-mg-low');
  // The last pressure, named in the right-hand gutter at the line's end (its unit in the key), clear of the rain scale.
  if (pValues.length) {
    // A rain scale label in the way moves it up or down a line, so the line is never left unnamed.
    const lastP = [...ready].reverse().find(h => seaLevelHpa(h.hour) !== null)!, at = py(seaLevelHpa(lastP.hour)!) + 3;
    const rainYs = rainMax >= RAIN_MIN_MM ? [ry(rainTop) + 3, tempY[1] - 1] : [];
    const y = [at, at - 10, at + 10, at - 20, at + 20].find(c => c >= tempY[0] + 8 && c <= tempY[1] && !rainYs.some(ry0 => Math.abs(ry0 - c) < 10));
    if (y !== undefined) parts.push(label(W - R + 3, y, pressureText(seaLevelHpa(lastP.hour)!, system), 'start', 'wg-mg-pressure-label'));
  }

  // Clouds at their heights, hour by hour, as the profile's moist layers shade them, softened so the hours run together.
  for (const y of [cloudY[0] - gap / 2, cloudY[1] + gap / 2]) parts.push(`<path class="wg-mg-sep" d="M${L} ${y}H${W - R}"/>`);
  // The floor is the lowest ground the hours stand on: the model's, or the place's where that is lower.
  const grounds = ready.flatMap(h => [h.hour.modelTerrainM, effectiveHourGroundM(h.hour)].filter((g): g is number => g !== null && Number.isFinite(g)));
  const floorM = grounds.length ? Math.min(...grounds) : 0;
  // The panel fits the layers and the model's high band (whatever its cover, so the scale doesn't change
  // with the day's cirrus): 6 km over the lowest ground at least, 12 km at most.
  const highBases = ready.map(h => highCloudBaseM(h.hour)), roomM = (m: number | null) => m === null ? floorM : m + HIGH_SHOWN_M;
  const topM = Math.max(...ready.flatMap((h, i) => [...h.layers.map(l => l.topM), roomM(highBases[i]!)]), floorM);
  const ceilM = Math.max(floorM + 6000, Math.min(floorM + 12000, topM + 500));
  // Heights by pressure level, as Windy's meteogram: the standard levels evenly spaced, so the low air where fog and
  // stratus sit gets room. Levels sit at fixed standard-atmosphere heights, so the axis doesn't move from hour to hour.
  const level = levelIndex(floorM), levelSpan = Math.max(1e-6, levelIndex(ceilM) - level);
  const cy = (m: number) => cloudY[1] - (levelIndex(Math.min(ceilM, Math.max(floorM, m))) - level) / levelSpan * cloudH;
  // Round heights, the higher ones further apart; one that comes within 14 px of the last drawn is left out.
  const ticks = baseUnitSystem(system) === 'imperial'
    ? [1000, 2000, 3000, 5000, 7000, 10000, 15000, 20000, 30000, 40000].map(ft => ft / 3.28084)
    : [500, 1000, 1500, 2000, 3000, 4000, 5000, 6000, 8000, 10000, 12000];
  let lastTickY = Infinity;
  for (const m of ticks) {
    if (m <= floorM || m >= ceilM || lastTickY - cy(m) < 14) continue;
    lastTickY = cy(m);
    parts.push(`<path class="wg-grid wg-mg-grid" d="M${L} ${fmt(cy(m))}H${W - R}"/>`);
    // Clear of the unit label at the panel's top.
    if (cy(m) > cloudY[0] + 20 && cy(m) < cloudY[1] - 4) parts.push(label(L - 3, cy(m) + 3, roundedElevationLabel(m, system), 'end'));
  }
  parts.push(label(L - 3, cloudY[0] + 8, unitLabel('elevation', system), 'end', 'wg-mg-unit'));
  // Each hour's layers as segments, then drawn as ribbons: a layer runs smoothly into the overlapping layer of the next
  // hour (top to top, base to base), and rounds off where it starts or ends, so decks and towers read as cloud, not steps.
  type Seg = { hi: number; a: number; m: number; b: number; t: number; bo: number; op: number; kind: 'stratus' | 'cumulus' | 'cirrus' };
  const segs: Seg[][] = [];
  for (const [hi, h] of ready.entries()) {
    const out: Seg[] = [];
    segs.push(out);
    // A layer reads its moisture; the model's cover caps it (its low cover under 2 km over the ground, its total above),
    // so a humid layer the model keeps mostly clear draws faint and under 5% not at all.
    const g = effectiveHourGroundM(h.hour) ?? floorM, total = h.hour.surface.cloudCoverTotalPercent ?? 100;
    const lowCap = h.hour.surface.cloudCoverLowPercent ?? total;
    const cell = (base: number, top: number, layerCover: number, kind: Seg['kind']) => {
      // A layer reaching past 2 km takes each cap by its share of depth, so a deep deck isn't held to low cover.
      const below = Math.min(1, Math.max(0, (g + LOW_CLOUD_TOP_AGL_M - base) / Math.max(1, top - base)));
      const cover = Math.min(100, layerCover, lowCap * below + total * (1 - below));
      if (cover < CLEAR_SKY_MAX_PERCENT || top <= floorM || base >= ceilM) return;
      const bo = cy(base), t = Math.min(cy(top), bo - 2);
      out.push({ hi, a: x(h.a), m: x(h.ms), b: x(h.b), t, bo, op: 0.06 + 0.84 * cover / 100, kind });
    };
    // Layers that overlap in height draw as one (the larger cover, and that layer's kind), so their shades don't stack. The
    // model's low cover shades the lowest layer under 2 km.
    const lows = h.layers.filter(l => l.baseM < g + LOW_CLOUD_TOP_AGL_M && l.topM > g + 100), low = lows.find(l => lows.every(o => o.baseM >= l.baseM));
    const merged: { base: number; top: number; cover: number; cumulus: boolean }[] = [];
    for (const l of [...h.layers].sort((p, q) => p.baseM - q.baseM)) {
      const cover = l === low ? Math.max(l.coverPercent, h.clouds[2] ?? 0) : l.coverPercent, last = merged.at(-1);
      if (cover < CLEAR_SKY_MAX_PERCENT) continue;
      if (last && l.baseM < last.top) Object.assign(last, { top: Math.max(last.top, l.topM), cover: Math.max(last.cover, cover), cumulus: cover > last.cover ? l.kind !== 'stratiform' : last.cumulus });
      else merged.push({ base: l.baseM, top: l.topM, cover, cumulus: l.kind !== 'stratiform' });
    }
    // The model's high cover shades its own band from that band's base, or the top of a profile layer reaching into it, up.
    // Its low cover with no layer under 2 km over this ground goes on one under 2 km over the model ground, if any; cover with
    // no layer to carry it has no height, so it is not drawn (the symbols and the readout still give it).
    const hb = highBases[hi];
    if (hb != null && (h.clouds[0] ?? 0) >= HIGH_STREAK_PERCENT) cell(Math.max(hb, ...merged.map(m => m.top)), ceilM, h.clouds[0]!, 'cirrus');
    if (!low) {
      const mg = h.hour.modelTerrainM ?? g, hit = merged.find(m => m.base < mg + LOW_CLOUD_TOP_AGL_M && m.top > mg + 100);
      if (hit) hit.cover = Math.max(hit.cover, h.clouds[2] ?? 0);
    }
    for (const m of merged) cell(m.base, m.top, m.cover, m.cumulus ? 'cumulus' : 'stratus');
    // Shapes of one hour never share height (a 2 px minimum can reach into the next): an upper one
    // stops at the top of the one below it.
    out.sort((p, q) => q.bo - p.bo);
    for (let k = 1; k < out.length; k++) {
      const s = out[k]!;
      s.bo = Math.min(s.bo, out[k - 1]!.t);
      if (s.bo - s.t < 1) out.splice(k--, 1);
    }
  }
  // Joins at each hour boundary, one to one: the pairs that overlap most in height first, never crossing another pair, cirrus
  // only with cirrus. A joined edge meets its partner half way; an unjoined edge lowers its top only (a base stays put)
  // and gives way to any edge beside it, so no two shapes of one hour share height at a boundary.
  const join = new Map<Seg, [Seg | null, Seg | null]>();
  for (const list of segs) for (const s of list) join.set(s, [null, null]);
  for (let hi = 1; hi < segs.length; hi++) {
    const left = segs[hi - 1]!, right = segs[hi]!;
    if (!left.length || !right.length || Math.abs(left[0]!.b - right[0]!.a) > 0.5) continue;
    for (const [s, o] of pairByOverlap(left, right, seg => [seg.t, seg.bo], (s, o) => (s.kind === 'cirrus') === (o.kind === 'cirrus'))) {
      join.get(s)![1] = o;
      join.get(o)![0] = s;
    }
  }
  // An edge: its top and base at the boundary, and whether its top may run level and round off (unjoined, not pushed, and
  // no shape above reaching below this top).
  const edge = (s: Seg, o: Seg | null, side: 0 | 1, list: Seg[]): [number, number, boolean] => {
    if (o) return [(s.t + o.t) / 2, (s.bo + o.bo) / 2, false];
    const t0 = s.t + (s.bo - s.t) * 0.3;
    let [et, eb] = [t0, s.bo], level = true;
    for (const n of list) {
      const p = join.get(n)![side];
      if (n === s) continue;
      // A neighbour's span at the edge: half way to its partner, or its full height where its top may run level.
      const [mt, mb] = p ? [(n.t + p.t) / 2, (n.bo + p.bo) / 2] : [n.t, n.bo];
      if (s.bo > n.t && mt < eb && mb > s.t) level = false;
      // Give way by the order at the hour's centre (shapes there are disjoint); a base never drops below cloudbase.
      if (mt < eb && mb > et) { if (s.bo <= n.t) et = Math.min(et, eb = Math.min(eb, mt)); else eb = Math.max(eb, et = Math.min(s.bo, Math.max(et, mb))); }
    }
    return [et, eb, level && et === t0 && eb === s.bo];
  };
  const puffs: string[] = [];
  let gi = 0;
  for (const [hi, list] of segs.entries()) for (const s of list) {
    const [prev, next] = join.get(s)!, [lt, lb, lr] = edge(s, prev, 0, list), [rt, rb, rr] = edge(s, next, 1, list), ww = s.b - s.a;
    // The top slopes to meet a join, or runs level where the shape ends and rounds down at its shoulder; cumulus tops are
    // two bumps of slightly varied size cresting at the layer top.
    const topAt = (px: number) => px < s.m ? (lr ? s.t : lt + (s.t - lt) * (px - s.a) / (s.m - s.a)) : rr ? s.t : s.t + (rt - s.t) * (px - s.m) / (s.b - s.m);
    const bump = Math.min((s.bo - s.t) * 0.35, ww * 0.14, 5), puffy = s.kind === 'cumulus' && bump >= 1, cf = puffy ? 0.08 : 0.25;
    const xy = (f: number, dy = 0) => `${fmt(s.a + ww * f)} ${fmt(topAt(s.a + ww * f) + dy)}`;
    let top = !lr ? '' : `Q${fmt(s.a)} ${fmt(s.t)} ${xy(cf)}`;
    if (puffy) {
      for (const [f0, f1, k] of [[0.08, 0.5, 0.8 + 0.1 * (hi % 3)], [0.5, 0.92, 1.1 - 0.2 * (hi % 2)]] as const) {
        const b = bump * k, c = Math.hypot(ww * (f1 - f0), topAt(s.a + ww * f1) - topAt(s.a + ww * f0)), r = (c * c / 4 + b * b) / (2 * b);
        top += `L${xy(f0, b)}A${fmt(r)} ${fmt(r)} 0 0 1 ${xy(f1, b)}`;
      }
    } else top += `L${fmt(s.m)} ${fmt(s.t)}`;
    top += !rr ? `L${fmt(s.b)} ${fmt(rt)}` : `L${xy(1 - cf)}Q${fmt(s.b)} ${fmt(s.t)} ${fmt(s.b)} ${fmt(rt)}`;
    const d = `M${fmt(s.a)} ${fmt(lt)}${top}L${fmt(s.b)} ${fmt(rb)}L${fmt(s.m)} ${fmt(s.bo)}L${fmt(s.a)} ${fmt(lb)}Z`;
    // The shade fades across the hour to meet its partner's at the boundary, so a ribbon never steps; the colour meets
    // there too (cumulus if either side is).
    const stop = (off: number, op: number, kind: Seg['kind']) => `<stop class="wg-mg-cloud-stop${kind === 'stratus' ? '' : ` is-${kind}`}" offset="${off}" stop-opacity="${fmt(op)}"/>`;
    const meet = (o: Seg | null) => o?.kind === 'cumulus' ? 'cumulus' : s.kind;
    const id = `${input.idPrefix}-mg-c${gi++}`;
    puffs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${fmt(s.a)}" x2="${fmt(s.b)}">${stop(0, prev ? (s.op + prev.op) / 2 : s.op, meet(prev))}${stop(0.5, s.op, s.kind)}${stop(1, next ? (s.op + next.op) / 2 : s.op, meet(next))}</linearGradient>`,
      `<path class="wg-mg-cloud${s.kind === 'stratus' ? '' : ` is-${s.kind}`}" style="fill:url(#${id})" d="${d}"/>`);
  }
  const cloudClip = `${input.idPrefix}-mg-cloud-clip`;
  parts.push(`<clipPath id="${cloudClip}"><rect x="${L}" y="${fmt(cloudY[0])}" width="${plotW}" height="${cloudH}"/></clipPath>`,
    // One light blur over every cell (one group, so a deck never thins where the data's step changes) softens the edges.
    `<filter id="${soft}" filterUnits="userSpaceOnUse" x="${L - 10}" y="${fmt(cloudY[0] - 10)}" width="${plotW + 20}" height="${cloudH + 20}"><feGaussianBlur stdDeviation="${fmt(Math.min(3, Math.max(1, HOUR_MS * pxPerMs * 0.2)))} 1"/></filter>`,
    `<g clip-path="url(#${cloudClip})"><g filter="url(#${soft})">${puffs.join('')}</g></g>`);
  // The model's ground, filled to the floor, where it stands above the floor: no forecast air below it. The place's own
  // ground is a wedge on the height axis, as the Windgram's launch.
  const modelGround = ready.filter(h => h.hour.modelTerrainM !== null && Number.isFinite(h.hour.modelTerrainM));
  if (modelGround.some(h => cy(h.hour.modelTerrainM!) < cloudY[1] - 1)) {
    const edge = modelGround.map(h => `L${fmt(x(h.a))} ${fmt(cy(h.hour.modelTerrainM!))}L${fmt(x(h.b))} ${fmt(cy(h.hour.modelTerrainM!))}`).join('');
    parts.push(`<path class="wg-mg-model-ground" clip-path="url(#${cloudClip})" d="M${fmt(x(modelGround[0]!.a))} ${fmt(cloudY[1])}${edge}L${fmt(x(modelGround.at(-1)!.b))} ${fmt(cloudY[1])}Z"><title>Model ground</title></path>`);
  }
  const placeM = ready.find(h => h.hour.fineTerrainM !== null)?.hour.fineTerrainM ?? null;
  if (placeM !== null && placeM < ceilM) {
    const y = cy(placeM);
    parts.push(`<path class="wg-launch" d="M${fmt(L - 7)} ${fmt(y - 4.5)}L${fmt(L + 1)} ${fmt(y)}L${fmt(L - 7)} ${fmt(y + 4.5)}Z"><title>Ground here</title></path>`);
  }
  // The freezing level over the clouds, named 0° at its end.
  const fl = series(h => { const m = freezingLevelM(h.hour); return m === null || m > ceilM ? null : m; }, m => Math.min(cy(m), cloudY[1] - 1));
  if (fl.some(p => p !== null)) {
    parts.push(`<path class="wg-mg-freezing-level" clip-path="url(#${cloudClip})" d="${path(fl)}"/>`);
    const end = [...fl].reverse().find((p): p is [number, number] => p !== null)!;
    parts.push(label(Math.min(end[0], W - R - 2), Math.max(cloudY[0] + 9, end[1] - 3), `${formatNumber(freezing)}°`, 'end', 'wg-mg-freezing-label'));
  }

  // Wind: the mean wind and the gusts as curves on a scale fitted to them; barbs under it, WMO style, in knots.
  const wind = (mps: number | null) => convertQuantity(mps, 'wind', system);
  const gustOf = ({ surface }: PublishedForecastHour) => surfaceGustMps(surface.windGustMps, surface.windSpeedMps);
  const wMax = Math.max(resolvedWindUnit(system) === 'mph' ? 15 : 20, ...ready.map(h => Math.max(wind(h.hour.surface.windGustMps) ?? 0, wind(h.hour.surface.windSpeedMps) ?? 0)));
  const wStep = [5, 10, 20, 40].find(s => (windH - 4) / Math.ceil(wMax / s) >= 14) ?? 40, wTop = Math.ceil(wMax / wStep) * wStep;
  const wy = (v: number) => windY[1] - 2 - v / wTop * (windH - 6);
  for (let v = 0; v <= wTop; v += wStep) {
    parts.push(`<path class="wg-grid wg-mg-grid" d="M${L} ${fmt(wy(v))}H${W - R}"/>`);
    if (wy(v) > windY[0] + 12) parts.push(label(L - 3, wy(v) + 3, formatNumber(v), 'end'));
  }
  parts.push(label(L - 3, windY[0] + 8, unitLabel('wind', system), 'end', 'wg-mg-unit'));
  parts.push(`<path class="wg-mg-gust-line" clip-path="url(#${clip})" d="${path(series(h => wind(gustOf(h.hour)), wy))}"/>`);
  parts.push(`<path class="wg-mg-wind" clip-path="url(#${clip})" d="${path(series(h => wind(h.hour.surface.windSpeedMps), wy))}"/>`);
  for (const h of barbHours) {
    const s = h.hour.surface;
    if (s.windSpeedMps === null || s.windDirectionDeg === null) continue;
    const kt = s.windSpeedMps * KNOTS_PER_MPS, barb = barbGeometry(kt, s.windDirectionDeg, BARB_STAFF, input.southernHemisphere);
    // The staff points into the wind; its middle (a calm ring's centre) sits on the hour at the row's centre.
    const rad = s.windDirectionDeg * Math.PI / 180, half = barb.calm ? 0 : BARB_STAFF / 2, dx = -Math.sin(rad) * half, dy = Math.cos(rad) * half;
    parts.push(`<g class="wg-mg-barb ${windBarbTierClass(kt)}" transform="translate(${fmt(x(h.ms) + dx)} ${fmt(barbY + barbH / 2 + dy)})">${barbShapeMarkup(barb)}</g>`);
  }
  parts.push('<g data-mg-cursor></g>');

  // The cursor layer: hour ticks, the cursor, its pill and its values.
  const hourLabel = (ms: number) => formatWindgramHourLabel(ms, clock);
  const tickEvery = plotW / ((t1 - t0) / HOUR_MS) * 6 >= 26 ? 6 : 12;
  const byValidAt = new Map(hours.map(h => [h.validAt, h]));
  const rainText = (mm: number) => `${formatPrecipitation(mm, system)} ${unitLabel('rainRate', system)}`;
  const tagWidth = (text: string) => text.length * 5.4;

  const cursor = (validAt: string | null, hollow = false): string => {
    const c = validAt === null ? undefined : byValidAt.get(validAt);
    const cx = c ? x(c.ms) : null, out: string[] = [];
    const gap = c && !c.hour ? (input.loading === false ? ' –' : ' …') : '';
    const pill = c ? weekdayTime(c.ms) + gap : null, pillW = pill ? pill.length * 5.6 + 10 : 0;
    const pillX = cx === null ? 0 : Math.min(Math.max(cx - pillW / 2, L - 8), W - R + 8 - pillW);
    for (const d of dayRange) {
      if (d.px < HOUR_LABEL_DAY_PX) continue;
      for (let ms = d.start + HOUR_MS; ms < d.end; ms += HOUR_MS) {
        if (Number(localHour.format(ms)) % tickEvery) continue;
        const tx = x(ms), w = hourLabel(ms).length * 6;
        out.push(`<path class="wg-mg-tick" d="M${fmt(tx)} ${plotTop}V${plotBottom}"/>`);
        if (!pill || tx + w / 2 < pillX - 4 || tx - w / 2 > pillX + pillW + 4) out.push(label(tx, axisY + 11, hourLabel(ms), 'middle', 'wg-mg-hour'));
      }
    }
    if (!c || cx === null || pill === null) return out.join('');
    out.push(`<path class="wg-mg-cursor${hollow ? ' is-hollow' : ''}" d="M${fmt(cx)} ${plotTop}V${plotBottom}"/>`,
      `<rect class="wg-mg-pill${hollow ? ' is-hollow' : ''}" x="${fmt(pillX)}" y="${axisY + 1}" width="${fmt(pillW)}" height="14" rx="7"/>`,
      label(pillX + pillW / 2, axisY + 11, pill, 'middle', `wg-mg-pill-label${hollow ? ' is-hollow' : ''}`));
    if (!c.hour) return out.join('');
    const s = c.hour.surface, tags: { y: number; text: string; className: string }[] = [];
    const dot = (y: number, className: string) => out.push(`<circle class="${className}" cx="${fmt(cx)}" cy="${fmt(y)}" r="2.8"/>`);
    const t = temp(c.air.temp), w = wind(s.windSpeedMps);
    if (t !== null) dot(ty(t), 'wg-mg-dot-temp');
    // A high or low named beside the cursor already reads its temperature.
    if (t !== null && !named.some(n => n.t === Math.round(t) && Math.abs(n.x - cx) < Math.max(34, 2 * HOUR_MS * pxPerMs))) { tags.push({ y: Math.max(ty(t) - 7, tempY[0] + 5), text: `${formatNumber(Math.round(t))}°`, className: 'wg-mg-val-temp' }); }
    if ((s.precipitationMmHr ?? 0) >= RAIN_MIN_MM) {
      const rateStr = rainText(s.precipitationMmHr!);
      const interval = precipIntervalDetail(s.precipitationMmHr!, c.hour.precipWindowH, c.hour.outlook, system);
      let text = rateStr;
      if (interval) {
        const room = Math.max(cx - L, W - R - cx) - 6;
        text = [`${rateStr} (${interval.totalText} / ${interval.compactWindow})`, `${rateStr} · ${interval.compactWindow}`, `${rateStr} · ${interval.hoursText}h`]
          .find(label => tagWidth(label) <= room) ?? rateStr;
      }
      tags.push({ y: tempY[1] - 6, text, className: 'wg-mg-val-rain' });
    }
    if (w !== null) {
      dot(wy(w), 'wg-mg-dot-wind');
      const dir = s.windDirectionDeg === null || s.windSpeedMps! * KPH_PER_MPS < CALM_KMH ? '' : `${compass16(s.windDirectionDeg)} `;
      const gust = gustOf(c.hour), g = gust === null ? null : displayedGustSpeed(gust, system);
      tags.push({ y: wy(wind(gust) ?? w) - 7, text: `${dir}${formatNumber(Math.round(w))}${g === null ? '' : ` G${formatNumber(g)}`}`, className: 'wg-mg-val-wind' });
    }
    // In rank order; a tag that would overlap one already placed or a named high or low moves across the cursor, then up
    // a row at a time inside the chart, else drops.
    const right = cx < W - R - 70, placed: [number, boolean][] = [];
    const free = (y: number, tw: number, onRight: boolean) => y - 5 >= plotTop && (onRight ? W - R - cx : cx - L) >= tw + 6 &&
      !placed.some(([py, r]) => r === onRight && Math.abs(py - y) < 11) &&
      !named.some(n => Math.abs(n.y - y) < 11 && (onRight ? n.x + n.hw > cx + 6 && n.x - n.hw < cx + 6 + tw : n.x - n.hw < cx - 6 && n.x + n.hw > cx - 6 - tw));
    for (const tag of tags) {
      const tw = tagWidth(tag.text);
      const spot = [0, 11, 22, 33].flatMap(up => [[tag.y - up, right], [tag.y - up, !right]] as [number, boolean][]).find(([y, r]) => free(y, tw, r));
      if (!spot) continue;
      placed.push(spot);
      out.push(label(spot[1] ? cx + 6 : cx - 6, spot[0] + 3.5, tag.text, spot[1] ? 'start' : 'end', `wg-mg-val ${tag.className}`));
    }
    return out.join('');
  };

  const readout = (validAt: string): string => {
    const c = byValidAt.get(validAt);
    if (!c) return '';
    const said = [weekdayTime(c.ms)];
    if (!c.hour) return [...said, input.loading === false ? 'unavailable' : 'loading'].join(', ');
    const s = c.hour.surface, wUnit = unitLabel('wind', system), tUnit = unitLabel('temperature', system);
    const speed = (mps: number) => `${formatNumber(Math.round(wind(mps)!))} ${wUnit}`;
    const t = temp(c.air.temp), td = temp(c.air.dew);
    // Said once: the temperature and dew point that follow are those of the launch, not of the model's ground.
    const atLaunch = input.siteM != null && c.air.site ? ' at launch' : '';
    if (t !== null) said.push(`temperature ${formatNumber(Math.round(t))} ${tUnit}${atLaunch}`);
    if (td !== null) said.push(`dew point ${formatNumber(Math.round(td))} ${tUnit}`);
    const rainMm = finiteScalar(s.precipitationMmHr);
    if (rainMm !== null) {
      const rateStr = rainText(rainMm);
      const interval = precipIntervalDetail(rainMm, c.hour.precipWindowH, c.hour.outlook, system);
      said.push(interval ? `precipitation ${rateStr} (${interval.windowTag}, ${interval.totalText})` : `precipitation ${rateStr}`);
    }
    if (s.cloudCoverTotalPercent !== null) {
      const [high, mid, low] = c.clouds, bands = high !== null && mid !== null ? ` (${low === null ? '' : `low ${Math.round(low)}, `}mid ${Math.round(mid)}, high ${Math.round(high)})` : '';
      said.push(`cloud ${Math.round(s.cloudCoverTotalPercent)}%${bands}`);
    }
    const fz = freezingLevelM(c.hour), slp = seaLevelHpa(c.hour);
    if (fz !== null) said.push(`freezing level ${roundedElevationLabel(fz, system)} ${unitLabel('elevation', system)}`);
    if (slp !== null) said.push(`QNH ${pressureText(slp, system)} ${unitLabel('pressure', system)}`);
    if (s.windSpeedMps !== null) {
      said.push(s.windSpeedMps * KPH_PER_MPS < CALM_KMH ? 'wind calm' : `wind ${s.windDirectionDeg === null ? '' : `${compass16(s.windDirectionDeg)} `}${speed(s.windSpeedMps)}`);
      if (s.windGustMps !== null) said.push(`gusts ${formatGust(gustOf(c.hour), system)}`);
    }
    if (c.storm) said.push(c.dryLightning && rainMm !== null && rainMm < STORM_BOLT_RAIN_MM_H ? 'dry lightning' : 'thunderstorm');
    else if (rainMm === null || (c.weatherUnknown && rainMm < RAIN_MIN_MM)) said.push('weather unavailable');
    else if (rainMm >= RAIN_MIN_MM) {
      const hourSky = classifySky(sampleOf(c)!);
      if (hourSky === 'sleet' || hourSky.includes('snow')) said.push(SKY_LABELS[hourSky].toLowerCase());
    }
    return said.join(', ');
  };

  const hourAt = (px: number): string | null => {
    if (px < L - 6 || px > W - R + 6) return null;
    return hours.reduce((m, h) => Math.abs(x(h.ms) - px) < Math.abs(x(m.ms) - px) ? h : m).validAt;
  };

  return { svg: frame(parts.join('')), hours: hours.map(h => h.validAt), hourAt, cursor, readout };
}

/** Surface pressure reduced to sea level through the standard atmosphere (QNH), hPa: the day's heating doesn't swing it. */
function seaLevelHpa(hour: PublishedForecastHour): number | null {
  const ps = hour.surfacePressureHpa ?? null, z = hour.modelTerrainM;
  if (ps === null || !Number.isFinite(ps) || z === null) return null;
  // Keep the four-decimal exponent used for the meteogram's QNH since #354.
  const qnhExponent = 5.2559;
  return ps * (1 - ISA.lapseKPerM * z / ISA.seaLevelK) ** -qnhExponent;
}

function pressureText(hpa: number, system: DisplayUnits): string {
  // Pressure reads without a thousands separator (1013 hPa), as on charts.
  return convertQuantity(hpa, 'pressure', system)!.toFixed(baseUnitSystem(system) === 'imperial' ? 2 : 0);
}

const freezingCache = new WeakMap<PublishedForecastHour, number | null>();
/** The highest height (MSL) where the air turns to freezing going up the profile (so a night inversion's cold floor doesn't
 * drag it down); the ground when it's freezing all the way up. */
function freezingLevelM(hour: PublishedForecastHour): number | null {
  if (freezingCache.has(hour)) return freezingCache.get(hour)!;
  const ground = hour.modelTerrainM, t0 = hour.surface.temperatureC;
  let out: number | null = null;
  if (ground !== null && t0 !== null) {
    let below: [number, number] = [ground, t0];
    for (const l of [...hour.levels].filter(l => l.heightM !== null && l.temperatureC !== null && l.heightM > ground).sort((a, b) => a.heightM! - b.heightM!)) {
      if (below[1] > 0 && l.temperatureC! <= 0) out = below[0] + (l.heightM! - below[0]) * below[1] / (below[1] - l.temperatureC!);
      below = [l.heightM!, l.temperatureC!];
    }
    if (out === null && t0 <= 0) out = ground;
  }
  freezingCache.set(hour, out);
  return out;
}

function path(points: readonly ([number, number] | null)[]): string {
  let d = '', pen = false;
  for (const p of points) {
    if (p === null) { pen = false; continue; }
    d += `${pen ? 'L' : 'M'}${fmt(p[0])} ${fmt(p[1])}`;
    pen = true;
  }
  return d;
}

function label(x: number, y: number, text: string, anchor: 'start' | 'middle' | 'end', className = 'wg-mg-label'): string {
  return `<text x="${fmt(x)}" y="${fmt(y)}" text-anchor="${anchor}" class="${className.includes('wg-mg-label') ? className : `wg-mg-label ${className}`}">${escape(text)}</text>`;
}

/**
 * A thunderstorm: a storm in the hour's hazards (the star rating's storm or the map's bolt at the point, both levels
 * alike); on a build without the storm level, where the rating has no say, high CAPE with rain.
 */
function thundery(hour: PublishedForecastHour, assessed: HourAssessment | null, capeFactor = 1): boolean {
  if (assessed?.hazards.some(hazard => hazard.id === 'storm')) return true;
  if (assessed && assessed.stormLevel.kind !== 'absent') return false;
  // Delete from here once `pnpm release:matrix` dates its `no storm level` row on both environments.
  if (assessed && assessed.factor !== null && assessed.factor !== 'night') return false;
  return (hour.surface.capeJkg ?? 0) * capeFactor >= HIGH_INSTABILITY_CAPE_JKG && (hour.surface.precipitationMmHr ?? 0) >= 1;
}

const cloudCache = new WeakMap<PublishedForecastHour, { clouds: Hour['clouds']; layers: Hour['layers']; highCloudOnly?: boolean }>();
function cloudRowsOf(hour: PublishedForecastHour): { clouds: Hour['clouds']; layers: Hour['layers']; highCloudOnly?: boolean } {
  let rows = cloudCache.get(hour);
  if (!rows) cloudCache.set(hour, rows = cloudRows(hour));
  return rows;
}

/**
 * The profile's cloud layers, and high, mid and low cover, %: high and mid the model's own layers (null where the model has
 * none: unknown, never guessed from the total), low the model's, else the profile's low layers. A band never exceeds the total.
 */
function cloudRows(hour: PublishedForecastHour): { clouds: Hour['clouds']; layers: Hour['layers']; highCloudOnly?: boolean } {
  const s = hour.surface, total = s.cloudCoverTotalPercent;
  const analysis = hour.levels.length ? analyzeHourCloudLayers(hour, hourSampling(hour)) : null;
  const layers = analysis?.layers ?? [];
  const lowLayers = layers.reduce<number | null>((m, l) => l.altitudeBand === 'low' ? Math.max(m ?? 0, l.coverPercent) : m, null);
  const model = (cover: number | null | undefined) => cover == null ? null : total === null ? cover : Math.min(cover, total);
  return {
    clouds: [model(s.cloudCoverHighPercent), model(s.cloudCoverMidPercent), model(s.cloudCoverLowPercent ?? lowLayers)],
    layers,
    highCloudOnly: analysis?.highCloudOnly,
  };
}

function sampleOf(h: Hour): SkySampleInput | null {
  if (!h.hour) return h.storm ? { storm: true, dryLightning: h.dryLightning, rainMmHr: null, tempC: null, totalCover: null } : null;
  const { hour } = h, s = hour.surface, ground = hour.modelTerrainM;
  // Rain, sleet or snow is judged in the air at the launch, as the curve reads it; at the model's ground where that air is
  // unknown or has lost the model's dew point.
  const { site } = h.air, atSite = site !== null && h.air.temp !== null && (h.air.dew !== null || s.dewPointC === null);
  const tempC = atSite ? h.air.temp : s.temperatureC;
  // A warm layer is looked for from the launch up, never in the levels a model fills in below its own ground.
  const aloft = () => (atSite && ground !== null ? hour.levels.filter(l => l.heightM !== null && l.heightM > ground) : hour.levels);
  return {
    storm: h.storm,
    dryLightning: h.dryLightning,
    showery: h.showery,
    rainMmHr: s.precipitationMmHr,
    tempC,
    dewPointC: atSite ? h.air.dew : s.dewPointC,
    surfacePressureHpa: atSite ? site.pressure : h.hour.surfacePressureHpa,
    warmLayerAloft: (s.precipitationMmHr ?? 0) >= RAIN_MIN_MM && hasWarmMeltingLayerAloft(aloft(), tempC, atSite ? site.z : ground),
    totalCover: s.cloudCoverTotalPercent,
    highCover: h.clouds[0],
    midCover: h.clouds[1],
    lowCover: h.clouds[2],
    highCloudOnly: h.highCloudOnly ?? (finiteScalar(h.clouds[1]) !== null && ((h.hour.cloudSupport ?? 0) & CLOUD_SUPPORT_MASK) === 0 ? undefined : false),
    lowOrOd: h.lowCloud || h.hour.overdeveloped === true || (((h.hour.cloudSupport ?? 0) & SUPPORT_OVERDEVELOPED) !== 0),
    weatherUnknown: h.weatherUnknown,
  };
}

/** The weather of a stretch of hours: nuanced dry-sky cover & cirrus, precipitation phase & intensity, showers, or storms. */
function slotSky(slot: readonly Hour[]): Sky | null {
  return classifySlotSky(slot.map(sampleOf));
}

/** Standard-atmosphere heights of the standard pressure levels from 1000 hPa up, m. */
const LEVEL_HEIGHTS_M = [111, 540, 762, 988, 1457, 1949, 3012, 4206, 5574, 7185, 9164, 10363, 11784, 13608];
/** A height's place on an axis of evenly spaced standard levels: 0 at 1000 hPa, 1 at 950 hPa, and so on. Below 1000 hPa
 * and above the last level it runs on at the nearest step's rate. */
export function levelIndex(m: number): number {
  const h = LEVEL_HEIGHTS_M, n = h.length;
  const i = m <= h[1]! ? 0 : m >= h[n - 2]! ? n - 2 : h.findIndex((z, k) => k > 0 && m < z) - 1;
  return i + (m - h[i]!) / (h[i + 1]! - h[i]!);
}

/** A weather symbol centred at (cx, cy): sun or moon, cirrus, layered cloud decks, drops, crystals or a bolt. */
function symbol(sky: Sky, day: boolean, cx: number, cy: number, scale: number): string {
  return `<g class="wg-mg-symbol" data-sky="${sky}" fill="none" stroke-linecap="round" stroke-linejoin="round" transform="translate(${fmt(cx)} ${fmt(cy)}) scale(${fmt(scale * 0.88)})"><title>${escape(SKY_LABELS[sky])}</title>${skySymbolMarkup(sky, !day)}</g>`;
}

/** The Meteogram's key in the layer Key's form, with the precipitation window and gust kind the model publishes. */
export function meteogramKeyMarkup(semantics: SiteForecast['semantics'], system: DisplayUnits, southernHemisphere: boolean, theme: WindgramTheme): string {
  const chart: KeyChart = { view: 'wg-meteogram', theme };
  const chip = (swatch: string, text: string) => keyChip(chart, swatch, text);
  const rain = semantics.precipitation === 'windowMeanRate' ? 'Precipitation, interval mean' : 'Precipitation';
  const gust = semantics.gust === 'hourMax' ? 'Gust, hour max' : semantics.gust === 'instant' ? 'Gust, instant' : 'Gust';
  return [
    keyGroup('Air', [
      chip('<path class="wg-mg-temp" d="M1 6H21"/>', 'Temperature'),
      chip('<path class="wg-mg-temp is-cold" d="M1 6H21"/>', 'Below freezing'),
      chip('<path class="wg-mg-dew" d="M1 6H21"/>', 'Dew point'),
      chip('<path class="wg-mg-pressure" d="M1 6H21"/>', `QNH, ${unitLabel('pressure', system)}`),
    ]),
    keyGroup('Cloud and rain', [
      chip('<rect class="wg-mg-rain" x="6" y="1" width="10" height="10"/>', `${rain}, ${unitLabel('rainRate', system)}`),
      chip('<rect class="wg-mg-cloud" fill-opacity="0.7" x="1" y="3" width="20" height="6" rx="3"/>', 'Cloud by height'),
      chip('<path class="wg-mg-freezing-level" d="M1 6H21"/>', 'Freezing level'),
      chip('<path class="wg-mg-model-ground" d="M1 12V7L8 5L14 6L21 4V12Z"/>', 'Model ground'),
      chip('<path class="wg-launch" d="M7 1.5L15 6L7 10.5Z"/>', 'Ground here'),
    ]),
    keyGroup(windTitle(system), [
      chip('<path class="wg-mg-wind" d="M1 6H21"/>', 'Wind 10 m'),
      chip('<path class="wg-mg-gust-line" d="M1 6H21"/>', gust),
    ]),
    keyGroup('', windTierChips(chart, system, southernHemisphere)),
    keyGroup('', [chip('<rect class="wg-mg-night" width="22" height="12"/>', 'Night')]),
  ].join('');
}
