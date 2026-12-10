// The Meteogram: the point's whole run on one time axis. Each day's best stars head it; below, the pilot ceiling as
// columns in the climb colours, the ground wind with its gusts and the wind 750 m up, then cloud, rain and storms.
// Nights are drawn at a sixth of their width; hours not loaded yet are hatched. Every scale is fixed, so hours
// arriving later only fill in.

import { decodeStarReason, formatNumber, pointCardValues, pointHourStars, type PointFrame } from '@av/client';
import { climbBandForNet, CLIMB_BANDS, KNOTS_PER_MPS, peakNetClimbMps, pilotCeiling } from '@av/contracts/units';
import { gustWindowExcessKmh, STAR_GUST_ANCHORS, STAR_RATING_PARAMETERS } from '@av/soaring';
import type { PublishedForecastHour, SiteForecast } from './internal-meteo.ts';
import { localInstantMs } from './internal-meteo.ts';
import { effectiveHourUsableLiftTopM } from './windgram-climb.ts';
import { convectiveCloudBaseM } from './windgram-clouds.ts';
import { compass16, convertQuantity, svgNumber as fmt, unitLabel, type UnitSystem } from './windgram-format.ts';
import { escapeMarkup as escape } from './windgram-markup.ts';
import type { WindgramTheme } from './windgram-theme.ts';
import { formatWindgramHourLabel } from './windgram-time-axis.ts';
import { windBarbTierClass } from './windgram-wind-tiers.ts';
import './styles/windgram-chart.css';
import './styles/windgram-meteogram.css';

type Daylight = { readonly sunrise: number; readonly sunset: number } | null;

export interface MeteogramInput {
  /** The forecast's loaded hours in time order. */
  readonly hours: readonly PublishedForecastHour[];
  /** Every hour the chart spans (validAt, in order), loaded or not: it fixes the time axis. */
  readonly axis: readonly string[];
  /** The spanned local days (YYYY-MM-DD) and their sun times. */
  readonly days: readonly { readonly key: string; readonly daylight: Daylight; readonly outlook: boolean }[];
  readonly timeZone: string;
  readonly width: number;
  readonly height: number;
  readonly system: UnitSystem;
  readonly theme: WindgramTheme;
  readonly semantics: SiteForecast['semantics'];
  /** The hour's loaded point frame: ceiling, climb, stars and storm reason, as the point card reads them. */
  readonly frame: (validAt: string) => PointFrame | undefined;
  /** The hour's gust window, h (its frame's interval), as the launch marks read it; null where unknown. */
  readonly gustWindowH: (validAt: string) => number | null;
  /** Prefixes the SVG's ids, unique per document. */
  readonly idPrefix: string;
}

export interface Meteogram {
  readonly svg: string;
  /** The drawn hours (validAt, in order): the keys and clicks step through these. */
  readonly hours: readonly string[];
  /** The spanned hour nearest `x` (SVG px), or null outside the plot. */
  hourAt(x: number): string | null;
  /** The cursor, its values and the hour axis for the hour (validAt), or the axis alone: the `[data-mg-cursor]` group's markup. */
  cursor(validAt: string | null, hollow?: boolean): string;
  /** The hour's values in words, for the screen reader. */
  readout(validAt: string): string;
}

/** The wind read above model ground: launch fit's `ALOFT_M`. */
const METEOGRAM_ALOFT_M = 750;
/** Night runs from sunset to an hour before sunrise at this share of its width. */
const NIGHT_RATE = 1 / 6, DUSK_MS = 0, DAWN_MS = 3_600_000;
/** An hour spans at most this far: a failed hour stays a gap. */
const MAX_STEP_MS = 3 * 3_600_000;
/** The lift panel's height above the run's lowest ground, m: the run's highest ceiling, in this range. */
const LIFT_MIN_SPAN_M = 1500, LIFT_MAX_SPAN_M = 5000;
/** The wind panel's top: 60 km/h, 40 mph. */
const WIND_TOP = { metric: 60, imperial: 40 } as const;
/** The rain bars' √ scale top, mm/h. */
const RAIN_TOP_MM = 8;
const ARROW_GAP_PX = 16, CALM_KMH = 5, RAIN_MIN_MM = 0.05, LOW_CLOUD_PERCENT = 35;
/** A day narrower than this shows no hour ticks. */
const DETAIL_DAY_PX = 70;
/** The launch marks' cross gust, km/h. */
const GUST_CROSS_KMH = STAR_GUST_ANCHORS[1][0];
const CHAR_PX = 5.6;

interface Hour {
  readonly validAt: string;
  readonly ms: number;
  /** Span start and end, ms. */
  readonly a: number;
  readonly b: number;
  /** A failed hour (or more) before this one: lines break. */
  readonly gapBefore: boolean;
  /** The loaded hour, or null while it loads. */
  readonly hour: PublishedForecastHour | null;
  readonly card: ReturnType<typeof pointCardValues> | null;
  /** The pilot ceiling, m MSL, its net climb and whether cloud base sets it; `rough` from the model column alone (outlook hours). */
  readonly lift: { readonly m: number; readonly climbMps: number | null; readonly cloudBase: boolean; readonly rough: boolean } | null;
  readonly aloftMps: number | null;
  readonly storm: boolean;
}

export function renderMeteogram(input: MeteogramInput): Meteogram {
  const { width: W, height: H, system, timeZone } = input;
  const compact = W < 520;
  const L = compact ? 30 : 38, R = compact ? 22 : 28;
  // A day the run reaches only by night (its last, say) is left off.
  const axisMs = input.axis.map(validAt => Date.parse(validAt));
  const days = input.days.filter(d => {
    const sun = d.daylight ?? { sunrise: localInstantMs(d.key, 0, timeZone), sunset: localInstantMs(d.key, 24, timeZone) };
    return axisMs.some(ms => ms >= sun.sunrise && ms <= sun.sunset);
  });
  const first = days[0], last = days.at(-1);
  const frame = (body: string, label: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" class="windgram wg-meteogram" data-wg-theme="${input.theme}" role="img" aria-label="${escape(label)}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${body}</svg>`;
  const none: Meteogram = { svg: frame('', 'Meteogram'), hours: [], hourAt: () => null, cursor: () => '', readout: () => '' };
  if (!first || !last || !input.axis.length) return none;
  const clip = `${input.idPrefix}-mg-clip`, hatch = `${input.idPrefix}-mg-hatch`;
  const t0 = localInstantMs(first.key, 0, timeZone), t1 = localInstantMs(last.key, 24, timeZone);

  // Time runs at full rate by day and `NIGHT_RATE` through the folded part of each night.
  const folds: [number, number][] = [];
  let foldFrom = t0;
  for (const day of days) {
    if (!day.daylight) { foldFrom = NaN; continue; }
    if (Number.isFinite(foldFrom) && day.daylight.sunrise - DAWN_MS > foldFrom) folds.push([foldFrom, day.daylight.sunrise - DAWN_MS]);
    foldFrom = day.daylight.sunset + DUSK_MS;
  }
  if (Number.isFinite(foldFrom) && t1 > foldFrom) folds.push([foldFrom, t1]);
  const knots: { ms: number; u: number }[] = [{ ms: t0, u: 0 }];
  for (const [a, b] of folds) {
    const prev = knots.at(-1)!;
    if (a > prev.ms) knots.push({ ms: a, u: prev.u + (a - prev.ms) });
    const at = knots.at(-1)!;
    knots.push({ ms: b, u: at.u + (b - at.ms) * NIGHT_RATE });
  }
  if (t1 > knots.at(-1)!.ms) knots.push({ ms: t1, u: knots.at(-1)!.u + (t1 - knots.at(-1)!.ms) });
  const total = knots.at(-1)!.u || 1, plotW = Math.max(1, W - L - R);
  const x = (ms: number) => {
    const t = Math.max(t0, Math.min(t1, ms));
    const i = Math.max(1, knots.findIndex(k => k.ms >= t));
    const p = knots[i - 1]!, q = knots[i] ?? p;
    const u = q.ms > p.ms ? p.u + (t - p.ms) / (q.ms - p.ms) * (q.u - p.u) : p.u;
    return L + u / total * plotW;
  };

  // Spans come from the axis, so an hour keeps its place before and after it loads.
  const loaded = new Map(input.hours.map(hour => [hour.validAt, hour]));
  const all = input.axis.map((validAt, i) => ({ validAt, ms: axisMs[i]! }));
  // A step longer than half again both its neighbours (or past `MAX_STEP_MS`) is a failed hour: a gap. Hourly to 3-hourly is a step.
  const step = (i: number) => i > 0 && i < all.length ? all[i]!.ms - all[i - 1]!.ms : null;
  const gapBefore = all.map((_, i) => {
    const d = step(i);
    if (d === null) return false;
    const around = Math.max(step(i - 1) ?? 0, step(i + 1) ?? 0);
    return d > MAX_STEP_MS || (around > 0 && d > 1.5 * around);
  });
  const hours: Hour[] = all.flatMap(({ validAt, ms }, i) => {
    if (ms < t0 || ms >= t1) return [];
    const back = step(i) !== null && !gapBefore[i] ? step(i) : null, fwd = step(i + 1) !== null && !gapBefore[i + 1] ? step(i + 1) : null;
    const own = Math.min(back ?? fwd ?? 3_600_000, fwd ?? back ?? 3_600_000);
    const hour = loaded.get(validAt) ?? null, pointFrame = hour ? input.frame(validAt) : undefined;
    const reason = pointFrame?.layers['star-rating-reason'], card = pointFrame ? pointCardValues(pointFrame) : null;
    return [{
      validAt, ms, gapBefore: gapBefore[i]!, a: Math.max(t0, ms - (back ?? own) / 2), b: Math.min(t1, ms + (fwd ?? own) / 2), hour,
      card, lift: hour ? hourLift(hour, card) : null,
      aloftMps: hour ? windAbove(hour, METEOGRAM_ALOFT_M) : null,
      storm: hour ? stormy(hour, reason?.status === 'valid' ? reason.value : null) : false,
    }];
  });
  if (!hours.length) return none;
  const ready = hours.filter((h): h is Hour & { hour: PublishedForecastHour } => h.hour !== null);

  const dayRange = days.map(d => {
    const start = localInstantMs(d.key, 0, timeZone), end = localInstantMs(d.key, 24, timeZone);
    const sun = d.daylight ?? { sunrise: start, sunset: end };
    return { ...d, start, end, sun, px: x(end) - x(start) };
  });
  const isDay = (ms: number) => dayRange.some(d => ms >= d.sun.sunrise && ms <= d.sun.sunset);
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' });
  const dayNumber = new Intl.DateTimeFormat('en-US', { timeZone, day: 'numeric' });
  const named = dayRange.map(d => {
    const noon = d.start + 12 * 3_600_000, daylight = hours.filter(h => h.ms >= d.sun.sunrise && h.ms <= d.sun.sunset);
    const stars = daylight.map(h => { const f = h.hour ? input.frame(h.validAt) : undefined; return f ? pointHourStars(f) : null; });
    const best = stars.reduce<number | null>((m, s) => typeof s === 'number' && (m === null || s > m) ? s : m, null);
    const starText = best !== null && best >= 0.5 ? `${String(best).replace(/^0(?=\.)/, '').replace('.5', '½')}★` : '', hazard = stars.includes('hazard') ? '⚠' : '';
    // Narrow days drop ◌ first (their columns already show the outlook), then keep one mark: the hazard, else the stars.
    const room = d.px - 3, marks = [`${d.outlook ? '◌' : ''}${starText}${hazard}`, `${starText}${hazard}`, hazard || starText];
    const fitAt = (size: number) => marks.findIndex(m => textPx(m, size) <= room);
    const day = weekday.format(noon), number = dayNumber.format(noon);
    // Sat/Sun and Tue/Thu keep two letters; the narrowest days, the date alone. Every day takes the form the narrowest needs.
    const names = [`${day} ${number}`, `${/^[ST]/.test(day) ? day.slice(0, 2) : day[0]}${number}`, number];
    const fit = names.findIndex(n => textPx(n) <= room);
    return { ...d, names, fit: fit < 0 ? 2 : fit, marks, markFit: [fitAt(10), fitAt(8)], room, mid: (x(Math.max(d.start, d.sun.sunrise)) + x(Math.min(d.end, d.sun.sunset))) / 2, daylight };
  });
  // So do the marks: every day drops ◌ together, then keeps one mark (the hazard first); 8 px before less.
  const level = Math.max(...named.map(d => d.fit));
  const markLevel = Math.max(...named.map(d => d.markFit[0]! < 0 ? (d.markFit[1]! < 0 ? 3 : d.markFit[1]!) : d.markFit[0]!));
  const heads = named.map(d => {
    const figure = markLevel > 2 ? '' : d.marks[markLevel]!;
    return { ...d, name: d.names[level]!, figure };
  });
  // One size for every day's marks.
  const tight = heads.some(d => textPx(d.figure) > d.room);
  // Headers stack in two lines where a day is too narrow for one; the choice depends on the axis alone.
  const stacked = heads.some(d => textPx(`${d.name} ${d.figure}`) > d.px - 3);

  // Bands: lift, wind (arrows lane on top), weather (cloud row, rain under it), the hour axis, the day headers. The top
  // margin clears the card's buttons, which float over the top right.
  const headH = stacked ? 24 : 14, axisH = 16, gap = 4, laneH = 14, cloudH = 10, top = 14;
  const flex = Math.max(90, H - top - headH - axisH - gap * 2);
  const weatherH = Math.min(48, Math.round(flex * 0.14)), liftH = Math.round((flex - weatherH) * 0.5), windH = flex - liftH - weatherH;
  let at = top;
  const band = (h: number) => { const y = at; at += h + gap; return [y, y + h] as const; };
  const liftY = band(liftH), windY = band(windH), weatherY = [at, at + weatherH] as const;
  const axisY = [weatherY[1] + 1, weatherY[1] + 1 + axisH] as const, headY = axisY[1];
  const plots = [liftY, windY, weatherY];
  const plotTop = liftY[0], plotBottom = weatherY[1];

  const parts: string[] = [
    `<defs><clipPath id="${clip}"><rect x="${L}" y="0" width="${plotW}" height="${H}"/></clipPath><pattern id="${hatch}" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path class="wg-mg-hatch" d="M0 0V5"/></pattern></defs>`,
    `<rect class="wg-mg-frame" width="${W}" height="${H}" rx="6"/>`,
  ];
  for (const [a, b] of plots) parts.push(`<rect class="wg-mg-plot" x="${L}" y="${a}" width="${plotW}" height="${b - a}"/>`);
  // Night shading, sunset to sunrise.
  const nights: [number, number][] = [];
  let dusk = t0;
  for (const d of dayRange) { if (d.sun.sunrise > dusk) nights.push([dusk, d.sun.sunrise]); dusk = d.sun.sunset; }
  if (t1 > dusk) nights.push([dusk, t1]);
  for (const [a, b] of nights) for (const [top, bottom] of plots) parts.push(`<rect class="wg-mg-night" x="${fmt(x(a))}" y="${top}" width="${fmt(x(b) - x(a))}" height="${bottom - top}"/>`);
  for (const d of dayRange.slice(1)) parts.push(`<path class="wg-mg-day" d="M${fmt(x(d.start))} ${plotTop}V${plotBottom}"/>`);
  // Hours still loading.
  for (const h of hours) if (!h.hour) for (const [top, bottom] of plots) parts.push(`<rect x="${fmt(x(h.a))}" y="${top}" width="${fmt(x(h.b) - x(h.a))}" height="${bottom - top}" fill="url(#${hatch})"/>`);

  // Day headers: name and best stars (◌ outlook, ⚠ a hazard hour).
  for (const d of heads) {
    const cx = Math.min(Math.max(d.mid, L + 14), W - R - 14);
    if (stacked) {
      parts.push(label(cx, headY + 10, d.name, 'middle', 'wg-mg-head'));
      if (d.figure) parts.push(label(cx, headY + 21, d.figure, 'middle', `wg-mg-stars${tight ? ' is-tight' : ''}`));
    } else {
      parts.push(`<text x="${fmt(cx)}" y="${headY + 10.5}" text-anchor="middle" class="wg-mg-label wg-mg-head">${escape(d.name)}${d.figure ? `<tspan class="wg-mg-stars"> ${escape(d.figure)}</tspan>` : ''}</text>`);
    }
  }

  const span = (h: Hour) => [x(h.a), x(h.b)] as const;
  const bar = (h: Hour) => { const [a, b] = span(h), pad = Math.min(0.6, (b - a) * 0.1); return [a + pad, Math.max(0.5, b - a - 2 * pad)] as const; };

  // Lift: the pilot ceiling as a column from the ground in the climb band's colour; a white cap where cloud base sets it.
  const grounds = ready.flatMap(h => { const g = h.hour.fineTerrainM ?? h.hour.modelTerrainM; return g === null ? [] : [g]; });
  const floorM = grounds.length ? Math.min(...grounds) : 0;
  const highest = Math.max(0, ...ready.map(h => h.lift?.m ?? 0));
  const topM = floorM + Math.min(LIFT_MAX_SPAN_M, Math.max(LIFT_MIN_SPAN_M, Math.ceil((highest - floorM) / 500) * 500));
  const ly = (m: number) => liftY[1] - (Math.min(topM, Math.max(floorM, m)) - floorM) / (topM - floorM) * (liftH - 4);
  const altStep = (system === 'imperial' ? 2000 : 1000) / (topM - floorM <= 2000 ? 2 : 1), toAlt = (m: number) => convertQuantity(m, 'elevation', system)!;
  for (let v = Math.ceil(toAlt(floorM) / altStep) * altStep; v <= toAlt(topM); v += altStep) {
    const y = ly(system === 'imperial' ? v * 0.3048 : v);
    parts.push(`<path class="wg-grid wg-mg-grid" d="M${L} ${fmt(y)}H${W - R}"/>`);
    if (y > liftY[0] + 6 && y < liftY[1] - 6) parts.push(label(L - 3, y + 3, system === 'imperial' ? `${v / 1000}k` : formatNumber(v), 'end'));
  }
  parts.push(label(W - R + 3, liftY[1] - 2, unitLabel('elevation', system), 'start', 'wg-mg-unit'));
  for (const h of ready) {
    const ceiling = h.lift?.m ?? null, ground = h.hour.fineTerrainM ?? h.hour.modelTerrainM ?? floorM;
    if (ceiling === null || ceiling <= ground) continue;
    const [a, w] = bar(h), top = ly(ceiling), climb = climbBandForNet(h.lift!.climbMps);
    parts.push(`<rect class="${h.lift!.rough ? 'wg-mg-lift wg-mg-rough' : climb?.className ?? 'wg-mg-lift'}" x="${fmt(a)}" y="${fmt(top)}" width="${fmt(w)}" height="${fmt(ly(ground) - top)}"/>`);
    if (h.lift!.cloudBase) parts.push(`<rect class="wg-mg-base" x="${fmt(a)}" y="${fmt(top)}" width="${fmt(w)}" height="2"/>`);
    if (ceiling > topM) parts.push(`<path class="wg-mg-over" d="M${fmt(a + w / 2 - 3)} ${liftY[0] + 5}l3-4 3 4z"/>`);
  }
  // A day whose every daylight hour has loaded with no usable lift draws ∅; an hour without the field leaves it open.
  for (const d of heads) {
    if (d.daylight.length && d.daylight.every(h => h.card?.noLift && !h.lift)) parts.push(label(d.mid, (liftY[0] + liftY[1]) / 2 + 4, '∅', 'middle', 'wg-mg-none'));
  }
  parts.push(`<path class="wg-mg-ground" d="M${L} ${liftY[1]}H${W - R}"/>`);

  // Wind: the ground wind, gusts as a band (red past the launch marks' cross gust), and the wind 750 m up dotted.
  const wind = (mps: number | null) => convertQuantity(mps, 'wind', system);
  const wTop = WIND_TOP[system], wStep = wTop / (windH - laneH >= 60 ? 4 : 2);
  const wy = (v: number) => windY[1] - 2 - Math.min(v, wTop) / wTop * (windH - laneH - 4);
  for (let v = 0; v <= wTop; v += wStep) {
    parts.push(`<path class="wg-grid wg-mg-grid" d="M${L} ${fmt(wy(v))}H${W - R}"/>`);
    parts.push(label(L - 3, wy(v) + 3, formatNumber(v), 'end'));
  }
  parts.push(label(W - R + 3, wy(0) + 1, unitLabel('wind', system), 'start', 'wg-mg-unit'));
  const crossAt = (h: Hour) => wind((GUST_CROSS_KMH + (input.semantics.gust === 'hourMax' ? gustWindowExcessKmh(input.gustWindowH(h.validAt) ?? 1) : 0)) / 3.6)!;
  // The cross line steps with each hour's gust window.
  parts.push(`<path class="wg-mg-cross" d="${hours.map((h, i) => `${i ? 'L' : 'M'}${fmt(x(h.a))} ${fmt(wy(crossAt(h)))}H${fmt(x(h.b))}`).join('')}"/>`);
  const runs: Hour[][] = [];
  for (const h of hours) {
    const s = h.hour?.surface;
    if (!s || s.windGustMps === null || s.windSpeedMps === null) continue;
    const run = runs.at(-1), prev = run?.at(-1);
    if (run && prev && hours.indexOf(h) === hours.indexOf(prev) + 1 && !h.gapBefore) run.push(h); else runs.push([h]);
  }
  const gust = (h: Hour) => wind(h.hour!.surface.windGustMps)!, mean = (h: Hour) => wind(h.hour!.surface.windSpeedMps)!;
  const polygon = (run: readonly Hour[], top: (h: Hour) => number, bottom: (h: Hour) => number, className: string) =>
    `<polygon class="${className}" clip-path="url(#${clip})" points="${[...run.map(h => `${fmt(x(h.ms))},${fmt(wy(top(h)))}`), ...[...run].reverse().map(h => `${fmt(x(h.ms))},${fmt(wy(bottom(h)))}`)].join(' ')}"/>`;
  for (const run of runs) {
    parts.push(polygon(run, gust, mean, 'wg-mg-gust'));
    if (run.some(h => gust(h) >= crossAt(h))) parts.push(polygon(run, h => Math.max(gust(h), crossAt(h)), h => Math.max(mean(h), crossAt(h)), 'wg-mg-gust is-cross'));
    const over = run.find(h => gust(h) > wTop);
    if (over) parts.push(`<path class="wg-mg-over is-wind" d="M${fmt(x(over.ms) - 3)} ${windY[0] + laneH + 3}l3-4 3 4z"/>`);
  }
  const series = (value: (h: Hour) => number | null) => hours.flatMap((h, i) => {
    const v = h.hour ? value(h) : null, cut = i > 0 && h.gapBefore ? [null] : [];
    return [...cut, v === null ? null : [x(h.ms), wy(v)] as [number, number]];
  });
  hours.forEach((h, i) => {
    const up = wind(h.aloftMps), before = i > 0 ? wind(hours[i - 1]!.aloftMps) : null;
    if (up !== null && up > wTop && !(before !== null && before > wTop)) parts.push(`<path class="wg-mg-over is-aloft" d="M${fmt(x(h.ms) - 3)} ${windY[0] + laneH + 3}l3-4 3 4z"/>`);
  });
  parts.push(`<path class="wg-mg-aloft" clip-path="url(#${clip})" d="${path(series(h => wind(h.aloftMps)))}"/>`);
  parts.push(`<path class="wg-mg-wind" clip-path="url(#${clip})" d="${path(series(h => wind(h.hour!.surface.windSpeedMps)))}"/>`);
  // Arrows in their lane on daylight hours at least `ARROW_GAP_PX` apart, pointing downwind, in the ground wind's barb tier.
  const arrowMid = windY[0] + laneH / 2;
  let lastArrow = -Infinity;
  for (const h of ready) {
    const s = h.hour.surface, cx = x(h.ms);
    if (s.windSpeedMps === null || cx < L + 5 || cx > W - R - 5 || !isDay(h.ms) || cx - lastArrow < ARROW_GAP_PX) continue;
    lastArrow = cx;
    if (s.windSpeedMps * 3.6 < CALM_KMH || s.windDirectionDeg === null) { parts.push(`<circle class="wg-mg-calm" cx="${fmt(cx)}" cy="${arrowMid}" r="2"/>`); continue; }
    parts.push(`<g class="${windBarbTierClass(s.windSpeedMps * KNOTS_PER_MPS)}" transform="translate(${fmt(cx)} ${arrowMid}) rotate(${fmt((s.windDirectionDeg + 180) % 360)})"><path class="wg-mg-arrow" d="M0-6.5 3.8-1.2H1.1V6H-1.1V-1.2H-3.8Z"/></g>`);
  }

  // Weather: cloud cover in one row (darker where low cloud is broken), rain bars hanging under it, a bolt per storm spell.
  const rainUnit = unitLabel('rainRate', system), rainTop = weatherY[0] + cloudH + 1, rainH = weatherY[1] - rainTop - 1;
  for (const h of ready) {
    const { cloudCoverTotalPercent: total, cloudCoverLowPercent: low, precipitationMmHr: p } = h.hour.surface;
    const [a, w] = bar(h);
    if (total !== null && total > 4) parts.push(`<rect class="wg-mg-cloud${(low ?? 0) >= LOW_CLOUD_PERCENT ? ' is-low' : ''}" x="${fmt(a)}" y="${weatherY[0] + 1}" width="${fmt(w)}" height="${cloudH - 2}" fill-opacity="${fmt(0.15 + 0.7 * total / 100)}"/>`);
    if (p !== null && p >= RAIN_MIN_MM) parts.push(`<rect class="wg-mg-rain${p >= 4 ? ' is-heavy' : p >= 1 ? ' is-moderate' : ''}" x="${fmt(a)}" y="${fmt(rainTop)}" width="${fmt(w)}" height="${fmt(Math.max(1.5, Math.sqrt(Math.min(p, RAIN_TOP_MM) / RAIN_TOP_MM) * rainH))}"/>`);
  }
  if (!compact && ready.some(h => (h.hour.surface.precipitationMmHr ?? 0) >= RAIN_MIN_MM)) parts.push(label(W - R + 3, rainTop + 7, rainUnit, 'start', 'wg-mg-unit wg-mg-rain-label'));
  let spell = false;
  for (const h of hours) {
    if (h.storm && !spell) parts.push(`<path class="wg-mg-storm" transform="translate(${fmt(Math.max(L, Math.min(W - R - 8, x(h.ms) - 4)))} ${fmt(weatherY[1] - 11)}) scale(0.45)" d="M11 0 3 12h6l-2 9 9-13h-6l3-8z"/>`);
    spell = h.storm;
  }
  parts.push('<g data-mg-cursor></g>');

  // The cursor layer: hour ticks (on wide days), the cursor, its pill and its values.
  const hourFormat = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });
  const localHour = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' });
  const hourLabel = (ms: number) => formatWindgramHourLabel(ms, hourFormat);
  const pxPerHour = plotW / (total / 3_600_000), tickEvery = pxPerHour * 3 >= 30 ? 3 : 6;
  const wide = new Set(dayRange.filter(d => d.px >= DETAIL_DAY_PX).map(d => d.key));
  const byValidAt = new Map(hours.map(h => [h.validAt, h]));
  const altText = (m: number) => `${formatNumber(Math.round(toAlt(m) / 10) * 10)} ${unitLabel('elevation', system)}`;
  const rainText = (mm: number) => { const v = convertQuantity(mm, 'rainRate', system)!; return formatNumber(v, v >= 10 ? 0 : v >= 0.1 ? 1 : 2); };

  const cursor = (validAt: string | null, hollow = false): string => {
    const c = validAt === null ? undefined : byValidAt.get(validAt);
    const cx = c ? x(c.ms) : null, out: string[] = [];
    const pill = c ? `${weekday.format(c.ms)} ${hourLabel(c.ms)}` : null, pillW = pill ? pill.length * CHAR_PX + 10 : 0;
    const pillX = cx === null ? 0 : Math.min(Math.max(cx - pillW / 2, L - 8), W - R + 8 - pillW);
    for (const d of dayRange) {
      if (!wide.has(d.key)) continue;
      for (let ms = Math.ceil(d.sun.sunrise / 3_600_000) * 3_600_000; ms <= d.sun.sunset; ms += 3_600_000) {
        if (Number(localHour.format(ms)) % tickEvery) continue;
        const tx = x(ms), w = hourLabel(ms).length * 6;
        out.push(`<path class="wg-mg-tick" d="M${fmt(tx)} ${plotTop}V${plotBottom}"/>`);
        if (!pill || tx + w / 2 < pillX - 4 || tx - w / 2 > pillX + pillW + 4) out.push(label(tx, axisY[0] + 11, hourLabel(ms), 'middle', 'wg-mg-hour'));
      }
    }
    if (!c || cx === null || pill === null) return out.join('');
    out.push(`<path class="wg-mg-cursor${hollow ? ' is-hollow' : ''}" d="M${fmt(cx)} ${plotTop}V${plotBottom}"/>`,
      `<rect class="wg-mg-pill${hollow ? ' is-hollow' : ''}" x="${fmt(pillX)}" y="${axisY[0] + 1}" width="${fmt(pillW)}" height="14" rx="7"/>`,
      label(pillX + pillW / 2, axisY[0] + 11, pill, 'middle', `wg-mg-pill-label${hollow ? ' is-hollow' : ''}`));
    if (!c.hour) return out.join('');
    const s = c.hour.surface, tags: { y: number; text: string; className: string }[] = [];
    const dot = (y: number, className: string) => out.push(`<circle class="${className}" cx="${fmt(cx)}" cy="${fmt(y)}" r="2.8"/>`);
    const ceiling = c.lift?.m ?? null, w = wind(s.windSpeedMps), g = wind(s.windGustMps), up = wind(c.aloftMps);
    if (ceiling !== null) { dot(ly(ceiling), 'wg-mg-dot-lift'); tags.push({ y: Math.max(liftY[0] + 8, ly(ceiling)), text: `${c.lift!.rough ? '≈' : ''}${altText(ceiling)}${c.lift!.cloudBase ? ' ☁' : ''}`, className: 'wg-mg-val-lift' }); }
    const stars = c.card?.stars;
    if (stars?.status === 'hazard' || (stars?.stars ?? 0) >= 0.5) tags.push({ y: liftY[1] - 8, text: stars!.status === 'hazard' ? '⚠' : `${String(stars!.stars).replace(/^0(?=\.)/, '').replace('.5', '½')}★`, className: 'wg-mg-val-stars' });
    if (w !== null) { dot(wy(w), 'wg-mg-dot-wind'); tags.push({ y: wy(Math.max(w, g ?? w)) - 7, text: `${s.windDirectionDeg === null || s.windSpeedMps! * 3.6 < CALM_KMH ? '' : `${compass16(s.windDirectionDeg)} `}${formatNumber(Math.round(w))}${g === null ? '' : ` G${formatNumber(Math.round(Math.max(g, w)))}`}`, className: 'wg-mg-val-wind' }); }
    if (up !== null) { dot(wy(up), 'wg-mg-dot-aloft'); tags.push({ y: up >= Math.max(w ?? 0, g ?? 0) ? Math.min(wy(up) - 7, (w === null ? Infinity : wy(Math.max(w, g ?? w)) - 7) - 12) : Math.min(wy(up) + 11, windY[1] - 3), text: `${system === 'imperial' ? '2,500 ft' : `${METEOGRAM_ALOFT_M} m`} ${formatNumber(Math.round(up))}`, className: 'wg-mg-val-aloft' }); }
    if ((s.precipitationMmHr ?? 0) >= RAIN_MIN_MM) tags.push({ y: rainTop + 8, text: `${rainText(s.precipitationMmHr!)} ${rainUnit}`, className: 'wg-mg-val-rain' });
    // In rank order; a tag that would overlap one already placed moves across the cursor, else drops.
    const right = cx < W - R - 70, placed: [number, boolean][] = [];
    for (const tag of tags) {
      const side = [right, !right].find(onRight => !placed.some(([y, r]) => r === onRight && Math.abs(y - tag.y) < 11) && (onRight ? cx < W - R - 30 : cx > L + 30));
      if (side === undefined) continue;
      placed.push([tag.y, side]);
      out.push(label(side ? cx + 6 : cx - 6, tag.y + 3.5, tag.text, side ? 'start' : 'end', `wg-mg-val ${tag.className}`));
    }
    return out.join('');
  };

  const readout = (validAt: string): string => {
    const c = byValidAt.get(validAt);
    if (!c) return '';
    const said = [`${weekday.format(c.ms)} ${hourLabel(c.ms)}`];
    if (!c.hour) return [...said, 'loading'].join(', ');
    const s = c.hour.surface, card = c.card, wUnit = unitLabel('wind', system);
    const speed = (mps: number | null) => mps === null ? null : `${formatNumber(Math.round(wind(mps)!))} ${wUnit}`;
    if (card?.stars?.text) said.push(card.stars.text);
    const lift = c.lift;
    if (lift) {
      said.push(`ceiling ${lift.rough ? 'about ' : ''}${altText(lift.m)}${lift.cloudBase ? ' at cloud base' : ''}`);
      const climb = convertQuantity(lift.climbMps, 'lift', system);
      if (climb !== null) said.push(`climb ${formatNumber(climb, system === 'imperial' ? 0 : 1)} ${unitLabel('lift', system)}`);
    } else if (card?.noLift) said.push('no lift');
    if (s.windSpeedMps !== null) {
      said.push(s.windSpeedMps * 3.6 < CALM_KMH ? 'wind calm' : `wind ${s.windDirectionDeg === null ? '' : `${compass16(s.windDirectionDeg)} `}${speed(s.windSpeedMps)}`);
      if (s.windGustMps !== null) said.push(`gusts ${speed(s.windGustMps)}`);
    }
    if (c.aloftMps !== null) said.push(`${system === 'imperial' ? '2,500 ft' : `${METEOGRAM_ALOFT_M} m`} up ${speed(c.aloftMps)}`);
    if (s.cloudCoverTotalPercent !== null) said.push(`cloud ${Math.round(s.cloudCoverTotalPercent)}%`);
    if (s.precipitationMmHr !== null) said.push(`rain ${s.precipitationMmHr < RAIN_MIN_MM ? '0' : rainText(s.precipitationMmHr)} ${rainUnit}`);
    if (c.storm) said.push('storm');
    return said.join(', ');
  };

  const hourAt = (px: number): string | null => {
    if (px < L - 6 || px > W - R + 6) return null;
    return hours.reduce((m, h) => Math.abs(x(h.ms) - px) < Math.abs(x(m.ms) - px) ? h : m).validAt;
  };

  return { svg: frame(parts.join(''), 'Meteogram'), hours: hours.map(h => h.validAt), hourAt, cursor, readout };
}

/** A header's width at `size` px, bold: the marks ★ ⚠ ◌ run wider than letters and digits. */
function textPx(text: string, size = 10): number {
  return [...text].reduce((w, c) => w + ('★⚠◌'.includes(c) ? 0.95 : c === ' ' ? 0.3 : 0.62) * size, 0);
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
 * A storm or showers at the point: the star rating's rain hazard by day; where the rating has no day (night, or no
 * rating), published CAPE and rain at the rating's shower thresholds.
 */
function stormy(hour: PublishedForecastHour, reason: number | null): boolean {
  const factor = reason === null ? null : decodeStarReason(reason).factor;
  if (factor === 'storm' || factor === 'showers') return true;
  if (factor !== null && factor !== 'night') return false;
  return (hour.surface.capeJkg ?? 0) >= STAR_RATING_PARAMETERS.showersCapeJkg && (hour.surface.precipitationMmHr ?? 0) >= STAR_RATING_PARAMETERS.showersRainMmPerHour;
}

/** The card's pilot ceiling; without the map's lift fields (an outlook hour), the model column's, rough. */
function hourLift(hour: PublishedForecastHour, card: ReturnType<typeof pointCardValues> | null): Hour['lift'] {
  if (card?.liftMslM != null) return { m: card.liftMslM, climbMps: card.climbMps, cloudBase: card.cloudBase, rough: false };
  if (card?.noLift || hour.mapLift.mslM !== null) return null;
  const ceiling = pilotCeiling(effectiveHourUsableLiftTopM(hour), convectiveCloudBaseM(hour));
  return ceiling && { m: ceiling.m, climbMps: peakNetClimbMps(hour.thermalVelocityMps), cloudBase: ceiling.cloudBase, rough: true };
}

/** The wind speed `aglM` above model ground from the profile, m/s; null without levels that reach it. */
function windAbove(hour: PublishedForecastHour, aglM: number): number | null {
  if (hour.modelTerrainM === null) return null;
  const z = hour.modelTerrainM + aglM;
  const nodes = [
    ...(hour.surface.windU !== null && hour.surface.windV !== null ? [{ z: hour.modelTerrainM + 10, u: hour.surface.windU, v: hour.surface.windV }] : []),
    ...hour.levels.flatMap(l => l.heightM !== null && l.uWindMps !== null && l.vWindMps !== null && l.heightM > hour.modelTerrainM! + 10 ? [{ z: l.heightM, u: l.uWindMps, v: l.vWindMps }] : []),
  ].sort((a, b) => a.z - b.z);
  const i = nodes.findIndex(n => n.z >= z);
  if (i <= 0) return null;
  const a = nodes[i - 1]!, b = nodes[i]!, f = (z - a.z) / (b.z - a.z);
  return Math.hypot(a.u + f * (b.u - a.u), a.v + f * (b.v - a.v));
}

/** The Meteogram's key: one swatch per mark, and the rain window and gust kind the model publishes. */
export function meteogramKeyMarkup(semantics: SiteForecast['semantics'], system: UnitSystem): string {
  const row = (swatch: string, text: string) =>
    `<li><svg viewBox="0 0 22 12" width="22" height="12" aria-hidden="true" class="windgram wg-meteogram">${swatch}</svg>${escape(text)}</li>`;
  const rain = semantics.precipitation === 'windowMeanRate' ? 'Rain, hour mean' : 'Rain';
  const gust = semantics.gust === 'hourMax' ? 'Gust, hour max' : semantics.gust === 'instant' ? 'Gust, instant' : 'Gust';
  const climb = CLIMB_BANDS.map((b, i) => `<rect class="${b.className}" x="${1 + i * 3.4}" y="1" width="3.4" height="10"/>`).join('');
  return `<ul class="wg-mg-key">${[
    row(climb, 'Ceiling, climb'),
    row('<rect class="wg-climb-light" x="6" y="3" width="10" height="8"/><rect class="wg-mg-base" x="6" y="3" width="10" height="2"/>', 'Cloud base'),
    row('<rect class="wg-mg-lift wg-mg-rough" x="6" y="1" width="10" height="10"/>', 'Ceiling, outlook'),
    row('<text x="11" y="10" text-anchor="middle" class="wg-mg-label wg-mg-stars">★</text>', 'Best stars'),
    row('<text x="11" y="10" text-anchor="middle" class="wg-mg-label wg-mg-stars">⚠</text>', 'Hazard hour'),
    row('<text x="11" y="10" text-anchor="middle" class="wg-mg-label wg-mg-stars">◌</text>', 'Outlook day'),
    row('<text x="11" y="10" text-anchor="middle" class="wg-mg-label wg-mg-none">∅</text>', 'No lift'),
    row('<path class="wg-mg-wind" d="M1 6H21"/>', 'Wind 10 m'),
    row('<rect class="wg-mg-gust" x="1" y="2" width="20" height="8"/>', gust),
    row('<rect class="wg-mg-gust is-cross" x="1" y="2" width="20" height="8"/>', 'Cross gust'),
    row('<path class="wg-mg-aloft" d="M1 6H21"/>', `Wind ${system === 'imperial' ? '2,500 ft' : `${METEOGRAM_ALOFT_M} m`} up`),
    row('<rect class="wg-mg-cloud" fill-opacity="0.6" x="1" y="3" width="20" height="6"/>', 'Cloud'),
    row('<rect class="wg-mg-cloud is-low" fill-opacity="0.8" x="1" y="3" width="20" height="6"/>', 'Low cloud'),
    row('<rect class="wg-mg-rain is-moderate" x="6" y="1" width="10" height="9"/>', `${rain}, ${unitLabel('rainRate', system)}`),
    row('<path class="wg-mg-storm" transform="translate(7 1) scale(0.48)" d="M11 0 3 12h6l-2 9 9-13h-6l3-8z"/>', 'Storm or showers'),
    row('<rect class="wg-mg-night" x="1" y="1" width="20" height="10"/>', 'Night'),
    row('<rect class="wg-mg-key-hatch" x="1" y="1" width="20" height="10"/>', 'Loading'),
  ].join('')}</ul>`;
}
