// Airspace over the point (Windgram: floors solid, ceilings dashed) and along the route (route section: shaded boxes
// under the forecast and one stepped line for the limit). Both charts name the airspace only in their cursor's readout.

import { byRank, isNoGo, limitHeightM, UNKNOWN_TAG, type ChartAirspace, type ChartLimit } from './airspace-limit.ts';
import type { PublishedForecastHour } from './internal-meteo.ts';
import { svgText as text } from './windgram-markup.ts';
import { svgNumber as fmt } from './windgram-format.ts';
import type { WindgramScale } from './windgram-vertical.ts';

/**
 * One airspace over a stretch of the route, `fromM`–`toM` along it, with its limits already in m MSL; `boxed` when it
 * limits flight (`limitsFlight`), so it draws a box and counts for the limit line.
 */
export interface RouteAirspace {
  readonly tag: string;
  readonly kind: ChartAirspace['kind'];
  readonly boxed: boolean;
  readonly fromM: number;
  readonly toM: number;
  readonly floorM: number | null;
  readonly ceilingM: number | null;
  /** The stretches read inside it, where the joined `fromM`–`toM` bridges short gaps: the cursor tests these. */
  readonly spans?: readonly (readonly [number, number])[];
  /** True when the floor is a flight level drawn at its conservative 960 hPa, ISA −20 °C height. */
  readonly flFloor?: boolean;
}

/** Tag type size and capital width, px. */
const TAG_SIZE = 9.5, TAG_CHAR = 6.2;
const tagWidth = (text: string) => text.length * TAG_CHAR + 6;
/** y of `m` on `scale`, unclamped: the plot clip cuts what falls outside. */
const rawY = (scale: WindgramScale, m: number) => scale.bottom - (m - scale.floorM) / (scale.topM - scale.floorM) * (scale.bottom - scale.top);

/** Floor and ceiling lines for each airspace along `runs`: each run a line through x and the profile hour drawn there. */
export function airspaceLinesMarkup(scale: WindgramScale, airspace: readonly ChartAirspace[], runs: readonly (readonly { x: number; hour: PublishedForecastHour | undefined }[])[]): string {
  return airspace.map(zone => {
    const line = (limit: ChartLimit | null, dash: boolean) => limit
      ? `<path d="${runs.map(run => run.map(({ x, hour }, i) => `${i ? 'L' : 'M'}${fmt(x)} ${fmt(rawY(scale, limitHeightM(limit, hour)))}`).join('')).join('')}" class="wg-as-line"${dash ? ' data-ceiling=""' : ''}/>`
      : '';
    return `<g class="wg-as"${isNoGo(zone) ? ' data-nogo=""' : ''}>${line(zone.floor, false)}${line(zone.ceiling, true)}</g>`;
  }).join('');
}

/** Note attached to route flight-level airspace floors (drawn at 960 hPa, ISA −20 °C). */
export const FL_FLOOR_NOTE = 'conservative floor (960 hPa)';
interface Zone { readonly tag: string; readonly nogo: boolean; readonly floor: number | null; readonly ceiling: number | null; readonly flFloor?: boolean }

/** The zones a chart names: none under its floor, and of the floors above its top only the lowest (`above`). */
function named<T extends { readonly floor: number | null; readonly ceiling: number | null }>(scale: WindgramScale, zones: readonly T[]): (T & { above: boolean })[] {
  const lowest = Math.min(...zones.map(zone => zone.floor !== null && zone.floor >= scale.topM ? zone.floor : Infinity));
  return zones.flatMap(zone => {
    if (zone.ceiling !== null && zone.ceiling <= scale.floorM) return [];
    const above = zone.floor !== null && zone.floor >= scale.topM;
    return above && zone.floor !== lowest ? [] : [{ ...zone, above }];
  });
}

/** A tag as SVG on a chip so it reads over the chart: its lines from x 3, the first baseline at `y`, `ROW` apart. */
function chip(lines: readonly string[], nogo: boolean, hot: boolean, unknown: boolean, y: number, fl?: boolean): string {
  const width = Math.max(...lines.map(tagWidth)), height = TAG_SIZE + 3 + (lines.length - 1) * ROW;
  return `<g class="wg-as-tag"${nogo ? ' data-nogo=""' : ''}${hot ? ' data-hot=""' : ''}${unknown ? ' data-unknown=""' : ''}>${fl ? `<title>${FL_FLOOR_NOTE}</title>` : ''}<rect x="0" y="${fmt(y - TAG_SIZE)}" width="${fmt(width)}" height="${fmt(height)}" rx="2"/>`
    + `${lines.map((line, i) => text(3, y + i * ROW, line, 'text-anchor="start"')).join('')}</g>`;
}

/** `value` in lines of at most `fits` characters, broken at spaces (a longer word is cut). */
function wrap(value: string, fits: number): string[] {
  const lines: string[] = [];
  for (const word of value.split(' ')) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + 1 + word.length <= fits) lines[lines.length - 1] = `${last} ${word}`;
    else for (let rest = word; rest || !lines.length; rest = rest.slice(fits)) { lines.push(rest.slice(0, fits)); if (!rest) break; }
  }
  return lines;
}

/** Stretch ends this close are one boundary, m: neighbouring reads' halfway points differ by float error. */
const JOIN_M = 1;

/** The boxed stretches the chart can show: some of each box between its floor and top. */
const shown = (scale: WindgramScale, airspace: readonly RouteAirspace[]) =>
  airspace.filter(zone => zone.boxed && zone.toM > zone.fromM && (zone.floorM ?? -Infinity) < scale.topM && (zone.ceilingM ?? Infinity) > scale.floorM);
/** From the ground up over a stretch whose lowest ground is `groundM` (m MSL, NaN unknown): you are in it from launch. */
const surface = (scale: WindgramScale, zone: RouteAirspace, groundM: number) =>
  zone.floorM === null || zone.floorM <= (Number.isFinite(groundM) ? Math.max(scale.floorM, groundM) : scale.floorM);

/** A box on the chart, its limits clamped to the plot. */
export function routeBoxRect(scale: WindgramScale, x: (atM: number) => number, zone: RouteAirspace) {
  const top = zone.ceilingM === null ? scale.top : Math.max(scale.top, rawY(scale, zone.ceilingM));
  const bottom = zone.floorM === null ? scale.bottom : Math.min(scale.bottom, rawY(scale, zone.floorM));
  return { x: x(zone.fromM), y: top, width: x(zone.toM) - x(zone.fromM), height: bottom - top };
}

/**
 * The route's airspace in two layers: `shade`, a box per stretch to draw under the forecast (stronger from the ground
 * and for no-go), and `line`, the limit along the route as steps: the lowest box's floor, or, where you are in it from
 * the ground, the top of it and every shelf it reaches into, dashed, in the hue of the zone it tops. Steps meet with a
 * vertical; a free end closes its box from floor to top. `lowestGround` is the lowest ground over a stretch, m MSL: a
 * box's shade reads it over the whole box, the line over each step.
 */
export function routeAirspaceMarkup(scale: WindgramScale, x: (atM: number) => number, airspace: readonly RouteAirspace[],
  lowestGround: (fromM: number, toM: number) => number = () => NaN): { shade: string; line: string } {
  const boxes = shown(scale, airspace), hue = (zone: RouteAirspace) => isNoGo(zone) ? ' data-nogo=""' : '';
  const shade = boxes.map(zone => {
    const box = routeBoxRect(scale, x, zone);
    return `<rect x="${fmt(box.x)}" y="${fmt(box.y)}" width="${fmt(box.width)}" height="${fmt(box.height)}" class="wg-as wg-as-shade"${hue(zone)}${surface(scale, zone, lowestGround(zone.fromM, zone.toM)) ? ' data-surface=""' : ''}/>`;
  }).join('');
  const cuts: number[] = [];
  for (const m of boxes.flatMap(zone => [zone.fromM, zone.toM]).sort((a, b) => a - b)) if (!cuts.length || m - cuts.at(-1)! > JOIN_M) cuts.push(m);
  const runs = cuts.slice(1).flatMap((to, i) => {
    const from = cuts[i]!, mid = (from + to) / 2, groundM = lowestGround(from, to);
    // A zone topped under the ground there is out of reach.
    const over = boxes.filter(zone => zone.fromM <= mid && mid < zone.toM && !(zone.ceilingM !== null && zone.ceilingM <= groundM));
    const floorOf = (zone: RouteAirspace) => surface(scale, zone, groundM) ? -Infinity : zone.floorM!;
    over.sort((a, b) => floorOf(a) - floorOf(b));
    if (!over.length) return [];
    // Floors within JOIN_M of the lowest are one floor: rank, then the lower top, picks the zone that draws it.
    const lowest = floorOf(over[0]!), low = over.filter(zone => floorOf(zone) <= lowest + JOIN_M)
      .sort((a, b) => byRank(a.kind, b.kind) || (a.ceilingM ?? Infinity) - (b.ceilingM ?? Infinity))[0]!;
    const box = routeBoxRect(scale, x, low), floor = box.y + box.height, inside = surface(scale, low, groundM);
    // From the ground, a shelf whose floor is at or under the top so far keeps you in: the line is the stack's top.
    let stackM = low.ceilingM ?? Infinity, owner = low;
    if (inside) for (const zone of over) if (floorOf(zone) <= stackM + JOIN_M) {
      const topM = zone.ceilingM ?? Infinity;
      if (topM > stackM + JOIN_M || (topM >= stackM - JOIN_M && byRank(zone.kind, owner.kind) < 0)) [stackM, owner] = [Math.max(stackM, topM), zone];
    }
    const top = stackM === Infinity ? scale.top : Math.max(scale.top, rawY(scale, stackM));
    return [{ from, to, nogo: isNoGo(inside ? owner : low), floor, top: inside ? top : box.y, inside, at: inside ? top : floor }];
  });
  const line = runs.map((run, i) => {
    const prev = runs[i - 1], next = runs[i + 1], x0 = x(run.from), x1 = x(run.to);
    const joined = prev && Math.abs(prev.to - run.from) <= JOIN_M;
    const sides = `${joined ? (prev.at !== run.at ? `M${fmt(x0)} ${fmt(prev.at)}V${fmt(run.at)}` : '') : `M${fmt(x0)} ${fmt(run.floor)}V${fmt(run.top)}`}`
      + `${next && Math.abs(next.from - run.to) <= JOIN_M ? '' : `M${fmt(x1)} ${fmt(run.floor)}V${fmt(run.top)}`}`;
    const flat = run.at > scale.top && run.at < scale.bottom
      ? `<path d="M${fmt(x0)} ${fmt(run.at)}H${fmt(x1)}" class="wg-as-line"${run.inside ? ' data-ceiling=""' : ''}/>` : '';
    return `<g class="wg-as"${run.nogo ? ' data-nogo=""' : ''}>${sides ? `<path d="${sides}" class="wg-as-line"/>` : ''}${flat}</g>`;
  }).join('');
  return { shade, line };
}

/** The box holding the cursor at `atM`, `heightM` m MSL, by rank (no-go, controlled, danger), then the lowest floor, if any. */
export function routeBoxAt(scale: WindgramScale, airspace: readonly RouteAirspace[], atM: number, heightM: number): RouteAirspace | undefined {
  const over = (zone: RouteAirspace) => (zone.spans ?? [[zone.fromM, zone.toM]]).some(([from, to]) => from <= atM && atM <= to);
  return shown(scale, airspace).filter(zone => over(zone) && (zone.floorM ?? -Infinity) <= heightM && heightM < (zone.ceilingM ?? Infinity))
    .sort((a, b) => byRank(a.kind, b.kind) || (a.floorM ?? -Infinity) - (b.floorM ?? -Infinity))[0];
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
  return ordered(scale, [...lowest.values()].map(zone => ({
    tag: zone.tag, nogo: isNoGo(zone), floor: zone.floorM, ceiling: zone.ceilingM, flFloor: zone.flFloor ?? /(?:^| )FL\d+$/.test(zone.tag)
  })));
}

/** The airspace over the point in `hour` (flight levels at its pressure), in readout order. */
export function pointZonesAt(scale: WindgramScale, airspace: readonly ChartAirspace[], hour: PublishedForecastHour | undefined) {
  const height = (limit: ChartLimit | null) => limit && limitHeightM(limit, hour);
  return ordered(scale, airspace.map(zone => ({ tag: zone.tag, nogo: isNoGo(zone), floor: height(zone.floor), ceiling: height(zone.ceiling) })));
}

/**
 * Readout zones as chips for the cursor's readout, from `top` down, at most `width` wide, a long name wrapped over
 * lines, as many lines as fit in `room` px (at least one); the last line names how many more are left out (`+2`). The
 * `hot` zone (the route box under the cursor) goes first with a heavier chip, in the list's own lines, so the tile keeps
 * its height as the cursor moves between boxes.
 */
export function airspaceRows(zones: ReturnType<typeof ordered>, top: number, width: number, room: number, hot?: string): { markup: string; height: number } {
  const fits = Math.max(4, Math.floor((width - 6) / TAG_CHAR)), most = Math.max(1, Math.floor((room - 2) / ROW));
  const layout = (list: typeof zones, lines: number) => {
    const chips: { lines: string[]; nogo: boolean; hot: boolean; unknown: boolean; fl?: boolean }[] = [];
    let used = 0;
    for (const zone of list) {
      const wrapped = wrap(`${zone.above ? '▲ ' : ''}${zone.tag}`, fits);
      if (chips.length && used + wrapped.length > lines) break;
      const kept = wrapped.slice(0, lines - used);
      // Out of room inside the first name: its last line kept ends in an ellipsis.
      if (kept.length < wrapped.length) kept[kept.length - 1] = `${kept.at(-1)!.slice(0, fits - 1)}…`;
      chips.push({ lines: kept, nogo: zone.nogo, hot: zone.tag === hot, unknown: zone.tag === UNKNOWN_TAG, fl: zone.flFloor });
      used += Math.min(wrapped.length, lines - used);
    }
    const last = chips.at(-1), more = list.length - chips.length;
    if (last && more) {
      const line = last.lines.at(-1)!, tail = ` +${more}`;
      if (line.length + tail.length <= fits) last.lines[last.lines.length - 1] = `${line}${tail}`;
      else if (used < lines) last.lines.push(tail.trim());
      else last.lines[last.lines.length - 1] = `${line.slice(0, Math.max(0, fits - tail.length - 1))}…${tail}`;
    }
    return { chips, rows: chips.reduce((sum, item) => sum + item.lines.length, 0) };
  };
  const first = zones.findIndex(zone => zone.tag === hot);
  const own = layout(zones, most);
  const { chips } = first > 0 ? layout([zones[first]!, ...zones.slice(0, first), ...zones.slice(first + 1)], own.rows) : own, height = own.rows;
  let row = 0;
  const markup = chips.map(item => { const at = row; row += item.lines.length; return chip(item.lines, item.nogo, item.hot, item.unknown, top + 2 + at * ROW + TAG_SIZE, item.fl); }).join('');
  return { markup, height: height ? height * ROW + 2 : 0 };
}
