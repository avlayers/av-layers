// Airspace over the point (Windgram) and along the route (route section): floors solid, ceilings dashed. The Windgram
// tags each airspace; the route names them only in its cursor's readout.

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

/** Tags at least this far apart, px, their type size and capital width; the top tag's baseline clears the sky strip. */
const TAG_GAP = 12, TAG_SIZE = 9.5, TAG_CHAR = 6.2, TAG_TOP = 24;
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

interface PlacedTag { readonly text: string; readonly nogo: boolean; readonly y: number }

/** The zones a chart names: none under its floor, and of the floors above its top only the lowest (`above`). */
function named<T extends { readonly floor: number | null; readonly ceiling: number | null }>(scale: WindgramScale, zones: readonly T[]): (T & { above: boolean })[] {
  const lowest = Math.min(...zones.map(zone => zone.floor !== null && zone.floor >= scale.topM ? zone.floor : Infinity));
  return zones.flatMap(zone => {
    if (zone.ceiling !== null && zone.ceiling <= scale.floorM) return [];
    const above = zone.floor !== null && zone.floor >= scale.topM;
    return above && zone.floor !== lowest ? [] : [{ ...zone, above }];
  });
}

/**
 * Tags laid out down the chart: each on its floor line (a ground-up zone on its ceiling, or the top edge when that is
 * above the chart); of the floors above the chart only the lowest, as `▲` on the top edge. Nudged apart, kept inside the
 * plot, lines staying where they are. Heights are m MSL where the tags stand.
 */
export function placeTags(scale: WindgramScale, zones: readonly { tag: string; nogo: boolean; floor: number | null; ceiling: number | null }[]): PlacedTag[] {
  const top = scale.top + TAG_TOP, bottom = scale.bottom - 2;
  const placed = named(scale, zones).map(zone => {
    if (zone.above) return { text: `▲ ${zone.tag}`, nogo: zone.nogo, y: top };
    // A floor under the chart reads as ground-up: the tag goes on the ceiling.
    const at = zone.floor !== null && zone.floor > scale.floorM ? zone.floor : zone.ceiling;
    return { text: zone.tag, nogo: zone.nogo, y: at === null ? top : Math.min(bottom, Math.max(top, rawY(scale, at) - 2)) };
  }).sort((a, b) => a.y - b.y);
  // More tags than the plot holds: the top ones (the ▲ first) give way to the low ones under the pilot.
  placed.splice(0, Math.max(0, placed.length - Math.floor((bottom - top) / TAG_GAP) - 1));
  for (let i = 1; i < placed.length; i++) placed[i] = { ...placed[i]!, y: Math.max(placed[i]!.y, placed[i - 1]!.y + TAG_GAP) };
  // Pushed past the floor, the stack moves back up from the bottom; the count above leaves it room.
  for (let i = placed.length - 1; i >= 0; i--) placed[i] = { ...placed[i]!, y: Math.min(placed[i]!.y, i === placed.length - 1 ? bottom : placed[i + 1]!.y - TAG_GAP) };
  return placed;
}

/** Tags as SVG, text anchored at `x` (`end`: right-aligned), on a chip so they read over the chart. */
function tagsMarkup(tags: readonly PlacedTag[], x: number, anchor: 'start' | 'end'): string {
  return tags.map(({ text: value, nogo, y }) => {
    const width = tagWidth(value), left = anchor === 'end' ? x - width + 3 : x - 3;
    return `<g class="wg-as-tag"${nogo ? ' data-nogo=""' : ''}><rect x="${fmt(left)}" y="${fmt(y - TAG_SIZE)}" width="${fmt(width)}" height="${fmt(TAG_SIZE + 3)}" rx="2"/>`
      + `${text(x, y, value, `text-anchor="${anchor}"`)}</g>`;
  }).join('');
}

/** The tags of `view.airspace` laid out for the hour at `hourIndex`, right-aligned on the plot's right edge, as SVG. */
export function airspaceTagsAt(view: WindgramScale & { readonly left: number; readonly plotWidth: number; readonly airspace?: readonly ChartAirspace[]; readonly hours: readonly { validAt: string }[]; readonly sourceHours: readonly PublishedForecastHour[] }, hourIndex: number): string {
  const validAt = view.hours[hourIndex]?.validAt, hour = view.sourceHours.find(item => item.validAt === validAt);
  const height = (limit: ChartLimit | null) => limit && limitHeightM(limit, hour);
  return tagsMarkup(placeTags(view, (view.airspace ?? []).map(zone => ({ tag: zone.tag, nogo: zone.nogo, floor: height(zone.floor), ceiling: height(zone.ceiling) }))), view.left + view.plotWidth - 4, 'end');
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

/**
 * The airspace over `fromM`–`toM` of the route, one per airspace at its lowest floor, in the order the readout names
 * them: no-go first, then the lowest floor; the lowest floor above the chart (`above`) last.
 */
export function routeZonesAt(scale: WindgramScale, airspace: readonly RouteAirspace[], fromM: number, toM: number) {
  const lowest = new Map<string, RouteAirspace>();
  for (const zone of airspace) {
    const seen = lowest.get(zone.tag);
    if (zone.fromM < toM && fromM < zone.toM && (!seen || (zone.floorM ?? -Infinity) < (seen.floorM ?? -Infinity))) lowest.set(zone.tag, zone);
  }
  return named(scale, [...lowest.values()].map(zone => ({ tag: zone.tag, nogo: zone.nogo, floor: zone.floorM, ceiling: zone.ceilingM })))
    .sort((a, b) => Number(a.above) - Number(b.above) || Number(b.nogo) - Number(a.nogo) || (a.floor ?? -Infinity) - (b.floor ?? -Infinity));
}

/**
 * `routeZonesAt` as chip rows for the cursor's readout, from `top` down, at most `width` wide and as many as fit in
 * `room` px (at least one); the last row names how many more are left out (`+2`).
 */
export function routeAirspaceRows(zones: ReturnType<typeof routeZonesAt>, top: number, width: number, room: number): { markup: string; height: number } {
  const shown = zones.slice(0, Math.max(1, Math.floor((room - 2) / ROW))), fits = Math.floor((width - 6) / TAG_CHAR);
  const markup = shown.map((zone, i) => {
    const more = i === shown.length - 1 && zones.length > shown.length ? ` +${zones.length - shown.length}` : '';
    const name = `${zone.above ? '▲ ' : ''}${zone.tag}`, space = fits - more.length;
    return tagsMarkup([{ text: `${name.length > space ? `${name.slice(0, space - 1)}…` : name}${more}`, nogo: zone.nogo, y: top + 2 + i * ROW + TAG_SIZE }], 3, 'start');
  }).join('');
  return { markup, height: shown.length ? shown.length * ROW + 2 : 0 };
}
