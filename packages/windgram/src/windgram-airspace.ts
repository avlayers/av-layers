// Airspace over the point (Windgram) and along the route (route section): floors solid, ceilings dashed; the route
// also shades each stretch. Both charts name the airspace only in their cursor's readout.

import type { PublishedForecastHour } from './internal-meteo.ts';
import { svgText as text } from './windgram-markup.ts';
import { svgNumber as fmt } from './windgram-format.ts';
import type { WindgramScale } from './windgram-vertical.ts';

/** A limit, m: above sea level, or above the chart's ground (`agl`); a flight level (`fl`) at its standard pressure in each hour's profile, else at `m`. */
interface ChartLimit { readonly m: number; readonly agl?: boolean; readonly fl?: number }

/** One airspace over the point: its tag (`CTR ANNECY D SFC–4000ft`), hue, and limits; a null floor is the surface, a null ceiling unlimited. */
export interface ChartAirspace {
  readonly tag: string;
  readonly nogo: boolean;
  readonly floor: ChartLimit | null;
  readonly ceiling: ChartLimit | null;
}

/** One airspace over a stretch of the route, `fromM`–`toM` along it, with its limits already in m MSL. */
export interface RouteAirspace {
  readonly tag: string;
  readonly nogo: boolean;
  readonly fromM: number;
  readonly toM: number;
  readonly floorM: number | null;
  readonly ceilingM: number | null;
}

/** Tag type size and capital width, px. */
const TAG_SIZE = 9.5, TAG_CHAR = 6.2;
const tagWidth = (text: string) => text.length * TAG_CHAR + 6;
const ISA_T0 = 288.15, ISA_LAPSE = 0.0065, ISA_EXPONENT = 5.25588, FOOT_M = 0.3048;

/** Height (m MSL) of flight level `fl`'s standard pressure in the hour's levels, or null where no two levels bracket it. */
export function flightLevelM(levels: PublishedForecastHour['levels'], fl: number): number | null {
  const pressure = 1013.25 * (1 - ISA_LAPSE * fl * 100 * FOOT_M / ISA_T0) ** ISA_EXPONENT;
  const known = levels.filter(level => level.pressureHpa != null && level.heightM != null)
    .map(level => ({ p: level.pressureHpa!, z: level.heightM! })).sort((a, b) => b.p - a.p);
  for (let i = 1; i < known.length; i++) {
    const below = known[i - 1]!, above = known[i]!;
    if (below.p >= pressure && pressure >= above.p && below.p > above.p) {
      return below.z + (above.z - below.z) * Math.log(below.p / pressure) / Math.log(below.p / above.p);
    }
  }
  return null;
}

/** A limit's height in `hour`, m MSL. */
export function limitHeightM(limit: ChartLimit, hour: PublishedForecastHour | undefined): number {
  if (limit.fl !== undefined && hour) return flightLevelM(hour.levels, limit.fl) ?? limit.m;
  if (limit.agl) return limit.m + (hour?.fineTerrainM ?? hour?.modelTerrainM ?? 0);
  return limit.m;
}

/** y of `m` on `scale`, unclamped: the plot clip cuts what falls outside. */
const rawY = (scale: WindgramScale, m: number) => scale.bottom - (m - scale.floorM) / (scale.topM - scale.floorM) * (scale.bottom - scale.top);

/** Floor and ceiling lines for each airspace along `runs`: each run a line through x and the profile hour drawn there. */
export function airspaceLinesMarkup(scale: WindgramScale, airspace: readonly ChartAirspace[], runs: readonly (readonly { x: number; hour: PublishedForecastHour | undefined }[])[]): string {
  return airspace.map(zone => {
    const line = (limit: ChartLimit | null, dash: boolean) => limit
      ? `<path d="${runs.map(run => run.map(({ x, hour }, i) => `${i ? 'L' : 'M'}${fmt(x)} ${fmt(rawY(scale, limitHeightM(limit, hour)))}`).join('')).join('')}" class="wg-as-line"${dash ? ' data-ceiling=""' : ''}/>`
      : '';
    return `<g class="wg-as"${zone.nogo ? ' data-nogo=""' : ''}>${line(zone.floor, false)}${line(zone.ceiling, true)}</g>`;
  }).join('');
}

interface Zone { readonly tag: string; readonly nogo: boolean; readonly floor: number | null; readonly ceiling: number | null }

/** The zones a chart names: none under its floor, and of the floors above its top only the lowest (`above`). */
function named<T extends { readonly floor: number | null; readonly ceiling: number | null }>(scale: WindgramScale, zones: readonly T[]): (T & { above: boolean })[] {
  const lowest = Math.min(...zones.map(zone => zone.floor !== null && zone.floor >= scale.topM ? zone.floor : Infinity));
  return zones.flatMap(zone => {
    if (zone.ceiling !== null && zone.ceiling <= scale.floorM) return [];
    const above = zone.floor !== null && zone.floor >= scale.topM;
    return above && zone.floor !== lowest ? [] : [{ ...zone, above }];
  });
}

/** A tag as SVG on a chip so it reads over the chart, its text starting at x 3 with its baseline at `y`. */
function chip(value: string, nogo: boolean, y: number): string {
  return `<g class="wg-as-tag"${nogo ? ' data-nogo=""' : ''}><rect x="0" y="${fmt(y - TAG_SIZE)}" width="${fmt(tagWidth(value))}" height="${fmt(TAG_SIZE + 3)}" rx="2"/>${text(3, y, value, 'text-anchor="start"')}</g>`;
}

/** Route stretches: a light tint between floor and ceiling over the stretch (stronger for no-go), the floor solid and the ceiling dashed. */
export function routeAirspaceMarkup(scale: WindgramScale, x: (atM: number) => number, airspace: readonly RouteAirspace[]): string {
  return airspace.map(zone => {
    const x0 = x(zone.fromM), x1 = x(zone.toM), top = zone.ceilingM === null ? scale.top : rawY(scale, zone.ceilingM), bottom = zone.floorM === null ? scale.bottom : rawY(scale, zone.floorM);
    const edge = (m: number | null, dash: boolean) => m === null ? '' : `<path d="M${fmt(x0)} ${fmt(rawY(scale, m))}H${fmt(x1)}" class="wg-as-line"${dash ? ' data-ceiling=""' : ''}/>`;
    return `<g class="wg-as"${zone.nogo ? ' data-nogo=""' : ''}><rect x="${fmt(x0)}" y="${fmt(top)}" width="${fmt(Math.max(0, x1 - x0))}" height="${fmt(Math.max(0, bottom - top))}" class="wg-as-tint"/>${edge(zone.floorM, false)}${edge(zone.ceilingM, true)}</g>`;
  }).join('');
}

/** Callout rows, px apart. */
const ROW = 14;

/** Zones in the order a readout names them: no-go first, then the lowest floor; the lowest floor above the chart (`above`) last. */
function ordered(scale: WindgramScale, zones: readonly Zone[]) {
  return named(scale, zones).sort((a, b) => Number(a.above) - Number(b.above) || Number(b.nogo) - Number(a.nogo) || (a.floor ?? -Infinity) - (b.floor ?? -Infinity));
}

/** The airspace over `fromM`–`toM` of the route, one per airspace at its lowest floor, in readout order. */
export function routeZonesAt(scale: WindgramScale, airspace: readonly RouteAirspace[], fromM: number, toM: number) {
  const lowest = new Map<string, RouteAirspace>();
  for (const zone of airspace) {
    const seen = lowest.get(zone.tag);
    if (zone.fromM < toM && fromM < zone.toM && (!seen || (zone.floorM ?? -Infinity) < (seen.floorM ?? -Infinity))) lowest.set(zone.tag, zone);
  }
  return ordered(scale, [...lowest.values()].map(zone => ({ tag: zone.tag, nogo: zone.nogo, floor: zone.floorM, ceiling: zone.ceilingM })));
}

/** The airspace over the point in `hour` (flight levels at its pressure), in readout order. */
export function pointZonesAt(scale: WindgramScale, airspace: readonly ChartAirspace[], hour: PublishedForecastHour | undefined) {
  const height = (limit: ChartLimit | null) => limit && limitHeightM(limit, hour);
  return ordered(scale, airspace.map(zone => ({ tag: zone.tag, nogo: zone.nogo, floor: height(zone.floor), ceiling: height(zone.ceiling) })));
}

/**
 * Readout zones as chip rows for the cursor's readout, from `top` down, at most `width` wide and as many as fit in
 * `room` px (at least one); the last row names how many more are left out (`+2`).
 */
export function airspaceRows(zones: ReturnType<typeof ordered>, top: number, width: number, room: number): { markup: string; height: number } {
  const shown = zones.slice(0, Math.max(1, Math.floor((room - 2) / ROW))), fits = Math.floor((width - 6) / TAG_CHAR);
  const markup = shown.map((zone, i) => {
    const more = i === shown.length - 1 && zones.length > shown.length ? ` +${zones.length - shown.length}` : '';
    const name = `${zone.above ? '▲ ' : ''}${zone.tag}`, space = fits - more.length;
    return chip(`${name.length > space ? `${name.slice(0, space - 1)}…` : name}${more}`, zone.nogo, top + 2 + i * ROW + TAG_SIZE);
  }).join('');
  return { markup, height: shown.length ? shown.length * ROW + 2 : 0 };
}
