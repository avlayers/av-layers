// The Meteogram: the point's weather over the shown days on one time axis: sky, storms, temperature and dew point with
// rain, wind arrows, and the ground wind with its gusts and the wind 750 m up. Nights are drawn at a third of their width.

import { decodeStarReason, formatNumber } from '@av/client';
import { KNOTS_PER_MPS } from '@av/contracts/units';
import { gustWindowExcessKmh, STAR_GUST_ANCHORS, STAR_RATING_PARAMETERS } from '@av/soaring';
import type { PublishedForecastHour, SiteForecast } from './internal-meteo.ts';
import { localInstantMs } from './internal-meteo.ts';
import { analyzeHourCloudLayers } from './windgram-clouds.ts';
import { compass16, convertQuantity, svgNumber as fmt, unitLabel, type UnitSystem } from './windgram-format.ts';
import { escapeMarkup as escape } from './windgram-markup.ts';
import { hourSampling } from './windgram-sampling.ts';
import type { WindgramTheme } from './windgram-theme.ts';
import { formatWindgramHourLabel } from './windgram-time-axis.ts';
import { windBarbTierClass } from './windgram-wind-tiers.ts';
import './styles/windgram-chart.css';
import './styles/windgram-meteogram.css';

type Daylight = { readonly sunrise: number; readonly sunset: number } | null;

export interface MeteogramInput {
  /** The forecast's hours in time order, night included; those of the shown days draw, their neighbours tell steps from gaps. */
  readonly hours: readonly PublishedForecastHour[];
  /** The shown local days (YYYY-MM-DD) and their sun times. */
  readonly days: readonly { readonly key: string; readonly daylight: Daylight; readonly outlook: boolean }[];
  readonly timeZone: string;
  readonly width: number;
  readonly height: number;
  readonly system: UnitSystem;
  readonly theme: WindgramTheme;
  readonly semantics: SiteForecast['semantics'];
  /** The hour's encoded star reason (`star-rating-reason`), null without one. */
  readonly starReason: (validAt: string) => number | null;
  /** The hour's gust window, h (its frame's interval), as the launch marks read it; null where unknown. */
  readonly gustWindowH: (validAt: string) => number | null;
  /** Prefixes the SVG's ids, unique per document. */
  readonly idPrefix: string;
}

export interface Meteogram {
  readonly svg: string;
  /** The drawn hour nearest `x` (SVG px), or null outside the plot. */
  hourAt(x: number): string | null;
  /** The cursor, the axis labels and the day highs for the hour (validAt), or none: the `[data-mg-cursor]` group's markup. */
  cursor(validAt: string | null, hollow?: boolean): string;
  /** The hour's values in words, for the screen reader. */
  readout(validAt: string): string;
}

/** The wind read above model ground: launch fit's `ALOFT_M`. */
const METEOGRAM_ALOFT_M = 750;
/** Night runs from an hour after sunset to two hours before sunrise at this share of its width. */
const NIGHT_RATE = 1 / 3, DUSK_MS = 3_600_000, DAWN_MS = 2 * 3_600_000;
/** An hour spans at most this far: a failed hour stays a gap. */
const MAX_STEP_MS = 3 * 3_600_000;
/** Hosts lower than this drop the sky rows. */
const SKY_MIN_HEIGHT = 260;
const ARROW_GAP_PX = 20, CALM_KMH = 5, FOG_SPREAD_C = 2, FOG_DRY_MM = 0.1, RAIN_MIN_MM = 0.05;
/** The launch marks' cross gust, km/h. */
const GUST_CROSS_KMH = STAR_GUST_ANCHORS[1][0];

interface Hour {
  readonly hour: PublishedForecastHour;
  readonly ms: number;
  /** Span start and end, ms. */
  readonly a: number;
  readonly b: number;
  /** A failed hour (or more) before this one: lines break. */
  readonly gapBefore: boolean;
  readonly aloftMps: number | null;
}

export function renderMeteogram(input: MeteogramInput): Meteogram {
  const { width: W, height: H, system, timeZone } = input;
  const compact = W < 520;
  const L = compact ? 32 : 40, R = compact ? 24 : 30;
  const first = input.days[0], last = input.days.at(-1);
  const frame = (body: string, label: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" class="windgram wg-meteogram" data-wg-theme="${input.theme}" role="img" aria-label="${escape(label)}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${body}</svg>`;
  const none: Meteogram = { svg: frame('', 'Meteogram'), hourAt: () => null, cursor: () => '', readout: () => '' };
  if (!first || !last) return none;
  const clip = `${input.idPrefix}-mg-clip`, hatch = `${input.idPrefix}-mg-hatch`;
  const t0 = localInstantMs(first.key, 0, timeZone), t1 = localInstantMs(last.key, 24, timeZone);

  // Time runs at full rate by day and `NIGHT_RATE` through the folded part of each night.
  const folds: [number, number][] = [];
  let foldFrom = t0;
  for (const day of input.days) {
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

  const all = input.hours.map(hour => ({ hour, ms: Date.parse(hour.validAt) }));
  // A step longer than half again both its neighbours (or past `MAX_STEP_MS`) is a failed hour: a gap. Hourly to 3-hourly is a step.
  const step = (i: number) => i > 0 && i < all.length ? all[i]!.ms - all[i - 1]!.ms : null;
  const gapBefore = all.map((_, i) => {
    const d = step(i);
    if (d === null) return false;
    const around = Math.max(step(i - 1) ?? 0, step(i + 1) ?? 0);
    return d > MAX_STEP_MS || (around > 0 && d > 1.5 * around);
  });
  const hours: Hour[] = all.flatMap(({ hour, ms }, i) => {
    if (ms < t0 || ms >= t1) return [];
    const back = step(i) !== null && !gapBefore[i] ? step(i) : null, fwd = step(i + 1) !== null && !gapBefore[i + 1] ? step(i + 1) : null;
    const own = Math.min(back ?? fwd ?? 3_600_000, fwd ?? back ?? 3_600_000);
    return [{ hour, ms, gapBefore: gapBefore[i]!, a: Math.max(t0, ms - (back ?? own) / 2), b: Math.min(t1, ms + (fwd ?? own) / 2), aloftMps: windAbove(hour, METEOGRAM_ALOFT_M) }];
  });
  if (!hours.length) return none;

  // Bands, scaled to the host; a low host drops the sky rows.
  const sky = H >= SKY_MIN_HEIGHT;
  const fixed = { head: 12, storm: 12, gap: 4, axis: 16, arrows: compact ? 16 : 20 };
  const flex = Math.max(60, H - fixed.head - fixed.storm - fixed.gap * 3 - fixed.axis - fixed.arrows);
  const skyH = sky ? Math.round(Math.min(36, flex * 0.15)) : 8, tempH = Math.round((flex - skyH) * 0.5), windH = flex - skyH - tempH;
  let cursorY = fixed.head;
  const band = (h: number) => { const top = cursorY; cursorY += h; return [top, top + h] as const; };
  const skyY = band(skyH);
  cursorY += fixed.gap;
  const stormY = band(fixed.storm), tempY = band(tempH);
  cursorY += fixed.gap;
  const arrowY = band(fixed.arrows), windY = band(windH);
  cursorY += fixed.gap;
  const axisY = band(fixed.axis);
  const plots = [skyY, [stormY[0], tempY[1]] as const, [arrowY[0], windY[1]] as const];
  const plotTop = plots[0]![0], plotBottom = windY[1];

  const parts: string[] = [
    `<defs><clipPath id="${clip}"><rect x="${L}" y="0" width="${plotW}" height="${H}"/></clipPath><pattern id="${hatch}" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path class="wg-mg-hatch" d="M0 0V5"/></pattern></defs>`,
    `<rect class="wg-mg-frame" width="${W}" height="${H}" rx="6"/>`,
  ];
  for (const [a, b] of plots) parts.push(`<rect class="wg-mg-plot" x="${L}" y="${a}" width="${plotW}" height="${b - a}"/>`);
  // Night shading (sunset to sunrise), and a notch on the axis under each folded stretch.
  const nights: [number, number][] = [];
  let dusk = t0;
  for (const day of input.days) {
    // A day without sun times (polar) draws as day.
    const sun = day.daylight ?? { sunrise: localInstantMs(day.key, 0, timeZone), sunset: localInstantMs(day.key, 24, timeZone) };
    if (sun.sunrise > dusk) nights.push([dusk, sun.sunrise]);
    dusk = sun.sunset;
  }
  if (input.days.some(d => d.daylight) && t1 > dusk) nights.push([dusk, t1]);
  for (const [a, b] of nights) for (const [top, bottom] of plots) parts.push(`<rect class="wg-mg-night" x="${fmt(x(a))}" y="${top}" width="${fmt(x(b) - x(a))}" height="${bottom - top}"/>`);
  for (const day of input.days.slice(1)) {
    const dx = fmt(x(localInstantMs(day.key, 0, timeZone)));
    parts.push(`<path class="wg-mg-day" d="M${dx} ${plotTop}V${plotBottom}"/>`);
  }
  const path = (points: readonly ([number, number] | null)[]) => {
    let d = '', pen = false;
    for (const p of points) {
      if (p === null) { pen = false; continue; }
      d += `${pen ? 'L' : 'M'}${fmt(p[0])} ${fmt(p[1])}`;
      pen = true;
    }
    return d;
  };
  const span = (h: Hour) => [x(h.a), x(h.b)] as const;

  // Sky: total cover, then mid (2 to 6 km above ground) and low cloud, in the Windgram's bands; a missing row is hatched.
  // A low host keeps the total row only.
  {
    const rows = sky ? 3 : 1, rowH = skyH / rows;
    parts.push(`<g class="wg-mg-axis-glyph" transform="translate(${L - 16} ${fmt(skyY[0] + rowH / 2 - 5)}) scale(0.45)"><path d="M6 18h11a4 4 0 0 0 0-8 6 6 0 0 0-11.5 1.5A3.3 3.3 0 0 0 6 18z"/></g>`);
    if (sky) ['M', 'L'].forEach((name, r) => parts.push(label(L - 5, skyY[0] + rowH * (r + 1.5) + 3, name, 'end', 'wg-mg-row')));
    hours.forEach(h => {
      const [a, b] = span(h);
      skyCover(h.hour, sky).forEach((v, r) => {
        const y = fmt(skyY[0] + rowH * r + 1), w = fmt(b - a + 0.4), hh = fmt(rowH - 2);
        if (v === null) parts.push(`<rect x="${fmt(a)}" y="${y}" width="${w}" height="${hh}" fill="url(#${hatch})"/>`);
        else if (v > 4) parts.push(`<rect class="wg-mg-cloud" x="${fmt(a)}" y="${y}" width="${w}" height="${hh}" fill-opacity="${fmt(0.12 + 0.68 * v / 100)}"/>`);
      });
    });
  }

  // Storm lane: a bolt at the start of each spell.
  const storms = new Set(hours.filter(h => stormy(h.hour, input.starReason(h.hour.validAt))).map(h => h.hour.validAt));
  let spell = false;
  for (const h of hours) {
    const storm = storms.has(h.hour.validAt);
    if (storm && !spell) parts.push(`<path class="wg-mg-storm" transform="translate(${fmt(Math.max(L, Math.min(W - R - 8, x(h.ms) - 4)))} ${stormY[0] + 1}) scale(0.48)" d="M11 0 3 12h6l-2 9 9-13h-6l3-8z"/>`);
    spell = storm;
  }

  // Temperature and dew point, 0° ruled; rain bars stand on the panel's foot on their own √ scale (right).
  const temp = (c: number | null) => convertQuantity(c, 'temperature', system);
  const tValues = hours.flatMap(h => [temp(h.hour.surface.temperatureC), temp(h.hour.surface.dewPointC)]).filter((v): v is number => v !== null);
  const freezing = temp(0)!;
  const tLow = tValues.length ? Math.min(...tValues) : freezing, tHigh = tValues.length ? Math.max(...tValues) : freezing + 10;
  const tStep = [5, 10, 20, 50].find(s => (tempH - 8) / ((tHigh - tLow + s) / s) >= 13) ?? 50;
  const tMin = Math.floor(tLow / tStep) * tStep, tMax = Math.max(Math.ceil(tHigh / tStep) * tStep, tMin + 2 * tStep);
  const ty = (v: number) => tempY[1] - 4 - (v - tMin) / (tMax - tMin) * (tempH - 8);
  for (let v = tMin; v <= tMax; v += tStep) {
    parts.push(`<path class="wg-grid wg-mg-grid" d="M${L} ${fmt(ty(v))}H${W - R}"/>`);
    if (ty(v) > tempY[0] + 22) parts.push(label(L - 4, ty(v) + 3, `${formatNumber(v)}°`, 'end'));
  }
  if (freezing > tMin && freezing < tMax) parts.push(`<path class="wg-mg-freezing" d="M${L} ${fmt(ty(freezing))}H${W - R}"/>`);
  const rainUnit = system === 'imperial' ? 'in/h' : 'mm/h', rainScale = system === 'imperial' ? 1 / 25.4 : 1;
  const rainH = tempH * 0.42, rainTop = Math.max(2, ...hours.map(h => h.hour.surface.precipitationMmHr ?? 0));
  for (const h of hours) {
    const p = h.hour.surface.precipitationMmHr;
    if (p === null || p < RAIN_MIN_MM) continue;
    const [a, b] = span(h), bh = Math.max(2, Math.sqrt(p / rainTop) * rainH), pad = Math.min(1.2, (b - a) * 0.12);
    parts.push(`<rect class="wg-mg-rain${p >= 4 ? ' is-heavy' : p >= 1 ? ' is-moderate' : ''}" x="${fmt(a + pad)}" y="${fmt(tempY[1] - bh)}" width="${fmt(Math.max(0.5, b - a - 2 * pad))}" height="${fmt(bh)}"/>`);
  }
  const rainLabel = (mm: number) => { const v = mm * rainScale; return formatNumber(v, v >= 10 ? 0 : v >= 0.1 ? 1 : 2); };
  if (hours.some(h => (h.hour.surface.precipitationMmHr ?? 0) >= RAIN_MIN_MM)) {
    parts.push(label(W - R + 3, tempY[1] - rainH + 3, rainLabel(rainTop), 'start', 'wg-mg-rain-label'), label(W - R + 3, tempY[1] - rainH + 12, rainUnit, 'start', 'wg-mg-rain-label wg-mg-unit'));
    // The square-root scale's 1 mm/h mark, the moderate bars' floor.
    const oneY = tempY[1] - Math.sqrt(1 / rainTop) * rainH;
    if (oneY > tempY[1] - rainH + 20) parts.push(`<path class="wg-mg-rain-tick" d="M${W - R} ${fmt(oneY)}h4"/>`, label(W - R + 6, oneY + 3, rainLabel(1), 'start', 'wg-mg-rain-label wg-mg-unit'));
  }
  // Fog: the gap between the lines where the spread is under 2 °C and it is dry.
  const foggy = (h: PublishedForecastHour) => {
    const { temperatureC: t, dewPointC: td, precipitationMmHr: p } = h.surface;
    return t !== null && td !== null && t - td < FOG_SPREAD_C && (p ?? 0) < FOG_DRY_MM;
  };
  for (let i = 0; i + 1 < hours.length; i++) {
    const p = hours[i]!, q = hours[i + 1]!;
    if (!foggy(p.hour) || !foggy(q.hour) || q.gapBefore) continue;
    const pt = (h: Hour, key: 'temperatureC' | 'dewPointC', dy: number) => `${fmt(x(h.ms))},${fmt(ty(temp(h.hour.surface[key])!) + dy)}`;
    parts.push(`<polygon class="wg-mg-fog" clip-path="url(#${clip})" points="${pt(p, 'temperatureC', -1.5)} ${pt(q, 'temperatureC', -1.5)} ${pt(q, 'dewPointC', 1.5)} ${pt(p, 'dewPointC', 1.5)}"/>`);
  }
  // A line breaks at a missing value and across a gap longer than a model step.
  const series = (value: (h: Hour) => number | null, y: (v: number) => number) => hours.flatMap((h, i) => {
    const v = value(h), gap = i > 0 && h.gapBefore ? [null] : [];
    return [...gap, v === null ? null : [x(h.ms), y(v)] as [number, number]];
  });
  parts.push(`<path class="wg-mg-dew" clip-path="url(#${clip})" d="${path(series(h => temp(h.hour.surface.dewPointC), ty))}"/>`);
  parts.push(`<path class="wg-mg-temp" clip-path="url(#${clip})" d="${path(series(h => temp(h.hour.surface.temperatureC), ty))}"/>`);
  const swatch = (y: number, className: string) => `<path class="${className}" d="M5 ${fmt(y)}H${Math.max(16, L - 20)}"/>`;
  parts.push(swatch(tempY[0] + 8, 'wg-mg-temp'), swatch(tempY[0] + 16, 'wg-mg-dew'));

  // Wind: the ground wind line, the wind 750 m up dotted, and gusts as a band, red where the launch marks turn cross.
  const wind = (mps: number | null) => convertQuantity(mps, 'wind', system);
  const wTopRaw = Math.max(wind(30 / 3.6)!, ...hours.map(h => Math.max(wind(h.hour.surface.windGustMps) ?? 0, wind(h.hour.surface.windSpeedMps) ?? 0, wind(h.aloftMps) ?? 0)));
  const wStep = [5, 10, 20, 30, 50].find(s => (windH - 6) / Math.ceil(wTopRaw / s) >= 13) ?? 50, wTop = Math.ceil(wTopRaw / wStep) * wStep;
  const wy = (v: number) => windY[1] - 3 - v / wTop * (windH - 6);
  for (let v = 0; v <= wTop; v += wStep) {
    parts.push(`<path class="wg-grid wg-mg-grid" d="M${L} ${fmt(wy(v))}H${W - R}"/>`);
    if (wy(v) > windY[0] + 22) parts.push(label(L - 4, wy(v) + 3, formatNumber(v), 'end'));
  }
  const gusts = hours.filter(h => h.hour.surface.windGustMps !== null && h.hour.surface.windSpeedMps !== null);
  const runs: Hour[][] = [];
  for (const h of gusts) {
    const run = runs.at(-1), prev = run?.at(-1);
    if (run && prev && hours.indexOf(h) === hours.indexOf(prev) + 1 && !h.gapBefore) run.push(h); else runs.push([h]);
  }
  const gustSemantics = input.semantics.gust;
  const crossAt = (h: Hour) => wind((GUST_CROSS_KMH + (gustSemantics === 'hourMax' ? gustWindowExcessKmh(input.gustWindowH(h.hour.validAt) ?? 1) : 0)) / 3.6)!;
  const polygon = (run: readonly Hour[], top: (h: Hour) => number, bottom: (h: Hour) => number, className: string) =>
    `<polygon class="${className}" clip-path="url(#${clip})" points="${[...run.map(h => `${fmt(x(h.ms))},${fmt(wy(top(h)))}`), ...[...run].reverse().map(h => `${fmt(x(h.ms))},${fmt(wy(bottom(h)))}`)].join(' ')}"/>`;
  for (const run of runs) {
    const gust = (h: Hour) => wind(h.hour.surface.windGustMps)!, mean = (h: Hour) => wind(h.hour.surface.windSpeedMps)!;
    parts.push(polygon(run, gust, mean, 'wg-mg-gust'));
    if (run.some(h => gust(h) >= crossAt(h))) parts.push(polygon(run, h => Math.max(gust(h), crossAt(h)), h => Math.max(mean(h), crossAt(h)), 'wg-mg-gust is-cross'));
  }
  parts.push(`<path class="wg-mg-aloft" clip-path="url(#${clip})" d="${path(series(h => wind(h.aloftMps), wy))}"/>`);
  parts.push(`<path class="wg-mg-wind" clip-path="url(#${clip})" d="${path(series(h => wind(h.hour.surface.windSpeedMps), wy))}"/>`);
  parts.push(swatch(windY[0] + 8, 'wg-mg-wind'), swatch(windY[0] + 16, 'wg-mg-aloft'));
  parts.push(label(W - R + 3, wy(0) + 1, unitLabel('wind', system), 'start', 'wg-mg-unit'));

  // Arrows on daylight hours at least `ARROW_GAP_PX` apart, pointing downwind, in the ground wind's barb tier; a dot when calm.
  const isDay = (ms: number) => input.days.some(d => d.daylight === null
    ? ms >= localInstantMs(d.key, 0, timeZone) && ms < localInstantMs(d.key, 24, timeZone) : ms >= d.daylight.sunrise && ms <= d.daylight.sunset);
  const arrowMid = arrowY[0] + fixed.arrows / 2;
  let lastArrow = -Infinity;
  for (const h of hours) {
    const s = h.hour.surface, cx = x(h.ms);
    if (s.windSpeedMps === null || cx < L + 5 || cx > W - R - 5 || !isDay(h.ms) || cx - lastArrow < ARROW_GAP_PX) continue;
    lastArrow = cx;
    if (s.windSpeedMps * 3.6 < CALM_KMH || s.windDirectionDeg === null) { parts.push(`<circle class="wg-mg-calm" cx="${fmt(cx)}" cy="${arrowMid}" r="2.2"/>`); continue; }
    parts.push(`<g class="${windBarbTierClass(s.windSpeedMps * KNOTS_PER_MPS)}" transform="translate(${fmt(cx)} ${arrowMid}) rotate(${fmt((s.windDirectionDeg + 180) % 360)})"><path class="wg-mg-arrow" d="M0-7.5 4.3-1.5H1.3V7H-1.3V-1.5H-4.3Z"/></g>`);
  }
  parts.push('<g data-mg-cursor></g>');

  // The cursor layer: day names, hour ticks, day highs and the cursor with its values, which push the rest aside.
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' });
  const dayNumber = new Intl.DateTimeFormat('en-US', { timeZone, day: 'numeric' });
  const hourFormat = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });
  const localHour = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' });
  const hourLabel = (ms: number) => formatWindgramHourLabel(ms, hourFormat);
  const dayStarts = input.days.map(d => ({ ...d, start: localInstantMs(d.key, 0, timeZone), end: localInstantMs(d.key, 24, timeZone) }));
  const pxPerHour = plotW / (total / 3_600_000);
  const tickEvery = pxPerHour * 3 >= 30 ? 3 : 6;
  const byValidAt = new Map(hours.map(h => [h.hour.validAt, h]));
  const highs = dayStarts.map(d => hours.filter(h => h.ms >= d.start && h.ms < d.end && h.hour.surface.temperatureC !== null)
    .reduce<Hour | null>((m, h) => m === null || h.hour.surface.temperatureC! > m.hour.surface.temperatureC! ? h : m, null));

  const cursor = (validAt: string | null, hollow = false): string => {
    const c = validAt === null ? undefined : byValidAt.get(validAt);
    const cx = c ? x(c.ms) : null;
    const out: string[] = [];
    const taken: [number, number][] = [];
    let pillDay: string | null = null;
    for (const d of dayStarts) {
      // The tag starts at the day's midnight, in the folded night, leaving its daylight hours their ticks.
      const noon = d.start + 12 * 3_600_000;
      const name = `${compact ? weekday.format(noon).slice(0, 2) : `${weekday.format(noon)} ${dayNumber.format(noon)}`}${d.outlook ? ' ◌' : ''}`;
      const w = name.length * 5.8 + 10, left = Math.min(Math.max(L, x(d.start) + 2), W - R - w);
      if (cx !== null && c && c.ms >= d.start && c.ms < d.end && Math.abs(cx - (left + w / 2)) < w / 2 + 20) { pillDay = weekday.format(noon); continue; }
      taken.push([left, left + w]);
      const selected = c !== undefined && c.ms >= d.start && c.ms < d.end;
      out.push(`<rect class="wg-mg-daytag${selected ? ' is-selected' : ''}" x="${fmt(left)}" y="${axisY[0] + 1}" width="${fmt(w)}" height="14" rx="7"/>`, label(left + w / 2, axisY[0] + 11, name, 'middle', `wg-mg-daytag-label${selected ? ' is-selected' : ''}`));
    }
    for (const [a, b] of folds) {
      const xm = (x(a) + x(b)) / 2;
      if (!taken.some(([l, r]) => xm + 5 > l && xm - 5 < r)) out.push(`<path class="wg-mg-fold" d="M${fmt(xm - 4)} ${axisY[0] + 6}l2-3 2 3 2-3 2 3"/>`);
    }
    const pill = c && cx !== null ? (pillDay ? `${pillDay} ${hourLabel(c.ms)}` : hourLabel(c.ms)) : null;
    const pillW = pill ? pill.length * 5.8 + 10 : 0;
    const pillX = cx === null ? 0 : Math.min(Math.max(cx - pillW / 2, L - 8), W - R + 8 - pillW);
    for (let ms = Math.ceil(t0 / 3_600_000) * 3_600_000; ms < t1; ms += 3_600_000) {
      if (!isDay(ms) || Number(localHour.format(ms)) % tickEvery) continue;
      const tx = x(ms);
      out.push(`<path class="wg-mg-tick" d="M${fmt(tx)} ${plotTop}V${plotBottom}"/>`);
      const w = hourLabel(ms).length * 6;
      if (taken.some(([a, b]) => tx + w / 2 > a - 4 && tx - w / 2 < b + 4) || (pill && tx + w / 2 > pillX - 4 && tx - w / 2 < pillX + pillW + 4)) continue;
      out.push(label(tx, axisY[0] + 11, hourLabel(ms), 'middle', 'wg-mg-hour'));
    }
    highs.forEach(h => {
      if (!h || (cx !== null && Math.abs(x(h.ms) - cx) < 44)) return;
      out.push(label(x(h.ms), Math.max(tempY[0] + 10, ty(temp(h.hour.surface.temperatureC)!) - 5), `${formatNumber(Math.round(temp(h.hour.surface.temperatureC)!))}°`, 'middle', 'wg-mg-high'));
    });
    if (!c || cx === null || pill === null) return out.join('');
    out.push(`<path class="wg-mg-cursor${hollow ? ' is-hollow' : ''}" d="M${fmt(cx)} ${plotTop}V${plotBottom}"/>`,
      `<rect class="wg-mg-pill${hollow ? ' is-hollow' : ''}" x="${fmt(pillX)}" y="${axisY[0] + 1}" width="${fmt(pillW)}" height="14" rx="7"/>`,
      label(pillX + pillW / 2, axisY[0] + 11, pill, 'middle', `wg-mg-pill-label${hollow ? ' is-hollow' : ''}`));
    const s = c.hour.surface;
    const tags: { y: number; text: string; className: string; rank: number }[] = [];
    const dot = (y: number, className: string, r = 3) => out.push(`<circle class="${className}" cx="${fmt(cx)}" cy="${fmt(y)}" r="${r}"/>`);
    const t = temp(s.temperatureC), td = temp(s.dewPointC), w = wind(s.windSpeedMps), g = wind(s.windGustMps), up = wind(c.aloftMps);
    if (t !== null) { dot(ty(t), 'wg-mg-dot-temp'); tags.push({ y: ty(t) - 7, text: `${formatNumber(Math.round(t))}°`, className: 'wg-mg-val-temp', rank: 1 }); }
    if (td !== null) { dot(ty(td), 'wg-mg-dot-dew', 2.6); tags.push({ y: ty(td) + 8, text: `${formatNumber(Math.round(td))}°`, className: 'wg-mg-val-dew', rank: 2 }); }
    if ((s.precipitationMmHr ?? 0) >= RAIN_MIN_MM) tags.push({ y: tempY[1] - 6, text: `${rainLabel(s.precipitationMmHr!)} ${rainUnit}`, className: 'wg-mg-val-rain', rank: 3 });
    if (up !== null) { dot(wy(up), 'wg-mg-dot-aloft'); tags.push({ y: wy(up), text: formatNumber(Math.round(up)), className: 'wg-mg-val-aloft', rank: 4 }); }
    if (w !== null) { dot(wy(w), 'wg-mg-dot-wind'); tags.push({ y: wy(w) - 8, text: `${s.windDirectionDeg === null || s.windSpeedMps! * 3.6 < CALM_KMH ? '' : `${compass16(s.windDirectionDeg)} `}${formatNumber(Math.round(w))}${g === null ? '' : ` G${formatNumber(Math.round(g))}`}`, className: 'wg-mg-val-wind', rank: 0 }); }
    // A label that would overlap a higher-ranked one moves across the cursor, else drops.
    const right = cx < W - R - 64, placed: [number, boolean][] = [];
    for (const tag of tags.sort((a, b) => a.rank - b.rank)) {
      const side = [right, !right].find(onRight => !placed.some(([y, r]) => r === onRight && Math.abs(y - tag.y) < 12) && (onRight ? cx < W - R - 40 : cx > L + 40));
      if (side === undefined) continue;
      placed.push([tag.y, side]);
      out.push(label(side ? cx + 6 : cx - 6, tag.y + 3.5, tag.text, side ? 'start' : 'end', `wg-mg-val ${tag.className}`));
    }
    return out.join('');
  };

  const readout = (validAt: string): string => {
    const c = byValidAt.get(validAt);
    if (!c) return '';
    const s = c.hour.surface, parts: string[] = [`${weekday.format(c.ms)} ${hourLabel(c.ms)}`];
    const quantity = (v: number | null, unit: string) => v === null ? null : `${formatNumber(Math.round(v))} ${unit}`;
    const tUnit = unitLabel('temperature', system), wUnit = unitLabel('wind', system);
    const t = quantity(temp(s.temperatureC), tUnit), td = quantity(temp(s.dewPointC), tUnit);
    if (t) parts.push(`temperature ${t}`);
    if (td) parts.push(`dew point ${td}`);
    if (s.precipitationMmHr !== null) parts.push(`rain ${s.precipitationMmHr < RAIN_MIN_MM ? '0' : rainLabel(s.precipitationMmHr)} ${rainUnit}`);
    if (s.windSpeedMps !== null) {
      parts.push(s.windSpeedMps * 3.6 < CALM_KMH ? 'wind calm' : `wind ${s.windDirectionDeg === null ? '' : `${compass16(s.windDirectionDeg)} `}${quantity(wind(s.windSpeedMps), wUnit)}`);
      if (s.windGustMps !== null) parts.push(`gusts ${quantity(wind(s.windGustMps), wUnit)}`);
    }
    const up = quantity(wind(c.aloftMps), wUnit);
    if (up) parts.push(`${METEOGRAM_ALOFT_M} m up ${up}`);
    if (storms.has(validAt)) parts.push('storm');
    return parts.join(', ');
  };

  const hourAt = (px: number): string | null => {
    if (px < L - 6 || px > W - R + 6) return null;
    return hours.reduce((m, h) => Math.abs(x(h.ms) - px) < Math.abs(x(m.ms) - px) ? h : m).hour.validAt;
  };

  return { svg: frame(parts.join(''), 'Meteogram'), hourAt, cursor, readout };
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

/** Total, then (when `layered`) mid and low cover, %; null where the model lacks the field. */
function skyCover(hour: PublishedForecastHour, layered: boolean): (number | null)[] {
  const total = hour.surface.cloudCoverTotalPercent, low = hour.surface.cloudCoverLowPercent;
  if (!layered) return [total];
  if (!hour.levels.length) return [total, null, low];
  const { layers } = analyzeHourCloudLayers(hour, hourSampling(hour));
  const band = (name: 'low' | 'mid') => layers.reduce((m, l) => l.altitudeBand === name ? Math.max(m, l.coverPercent) : m, 0);
  return [total, band('mid'), low ?? band('low')];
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
  return `<ul class="wg-mg-key">${[
    row('<path class="wg-mg-temp" d="M1 6H21"/>', 'Temperature'),
    row('<path class="wg-mg-dew" d="M1 6H21"/>', 'Dew point'),
    row('<rect class="wg-mg-fog" x="1" y="2" width="20" height="8"/>', 'Fog'),
    row('<rect class="wg-mg-rain is-moderate" x="6" y="2" width="10" height="9"/>', `${rain}, ${system === 'imperial' ? 'in' : 'mm'}/h`),
    row('<path class="wg-mg-storm" transform="translate(7 1) scale(0.48)" d="M11 0 3 12h6l-2 9 9-13h-6l3-8z"/>', 'Storm or showers'),
    row('<path class="wg-mg-wind" d="M1 6H21"/>', 'Wind 10 m'),
    row('<path class="wg-mg-aloft" d="M1 6H21"/>', `Wind ${METEOGRAM_ALOFT_M} m up`),
    row('<rect class="wg-mg-gust" x="1" y="2" width="20" height="8"/>', gust),
    row('<rect class="wg-mg-gust is-cross" x="1" y="2" width="20" height="8"/>', 'Cross gust'),
    row('<rect class="wg-mg-cloud" fill-opacity="0.6" x="1" y="2" width="20" height="8"/>', 'Cloud: total, mid, low'),
    row('<rect class="wg-mg-night" x="1" y="1" width="20" height="10"/><path class="wg-mg-fold" d="M7 7l2-3 2 3 2-3 2 3"/>', 'Night, compressed'),
  ].join('')}</ul>`;
}
