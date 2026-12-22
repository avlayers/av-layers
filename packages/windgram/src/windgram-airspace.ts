// Airspace over the point (Windgram: floors solid, ceilings dashed) and along the route (route section: hatched
// volumes and boundary strokes over the climb dome). Both charts name the airspace only in their cursor's readout.

import { byRank, isCaution, isNoGo, limitHeightM, UNKNOWN_TAG, type ChartAirspace, type ChartLimit } from './airspace-limit.ts';
import type { PublishedForecastHour } from './internal-meteo.ts';
import { escapeMarkup, svgText as text } from './windgram-markup.ts';
import { svgNumber as fmt } from './windgram-format.ts';
import type { WindgramScale } from './windgram-vertical.ts';

/**
 * One airspace over a stretch of the route, `fromM`–`toM` along it, with its limits already in m MSL; `boxed` when it
 * limits flight (`limitsFlight`), so it draws a box and counts for the limit line.
 */
export interface RouteAirspace {
  readonly equipment?: ChartAirspace['equipment'];
  readonly terrainMissing?: boolean;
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

function boundary(zone: ChartAirspace, limit: ChartLimit | null, hour: PublishedForecastHour | undefined) {
  if (!limit || (zone.equipment && limit.agl && hour?.fineTerrainM == null && hour?.modelTerrainM == null)) return null;
  return limitHeightM(limit, hour);
}

/** Floor and ceiling lines for each airspace along `runs`: each run a line through x and the profile hour drawn there. */
export function airspaceLinesMarkup(scale: WindgramScale, airspace: readonly ChartAirspace[], runs: readonly (readonly { x: number; hour: PublishedForecastHour | undefined }[])[]): string {
  let row = 0;
  return airspace.map(zone => {
    const line = (limit: ChartLimit | null, dash: boolean) => {
      if (!limit) return '';
      let path = '';
      for (const run of runs) {
        let draw = false;
        for (const { x, hour } of run) {
          const height = boundary(zone, limit, hour);
          if (height !== null) path += `${draw ? 'L' : 'M'}${fmt(x)} ${fmt(rawY(scale, height))}`;
          draw = height !== null;
        }
      }
      return path ? `<path d="${path}" class="wg-as-line"${dash ? ' data-ceiling=""' : ''}/>` : '';
    };
    if (zone.equipment) {
      const x = runs[0]?.[0]?.x;
      if (x === undefined) return '';
      return `<g class="wg-as"><title>${escapeMarkup(zone.tag)}</title>${line(zone.floor, true)}${line(zone.ceiling, true)}${equipmentLabel(x, scale.top + 12 * ++row, zone.equipment)}</g>`;
    }
    const caution = isCaution(zone);
    return `<g class="wg-as"${isNoGo(zone) ? ' data-nogo=""' : caution ? ' data-caution=""' : ''}>${line(zone.floor, caution)}${line(zone.ceiling, true)}</g>`;
  }).join('');
}

const equipmentLabel = (x: number, y: number, code: string) => text(x + 3, y, code, 'class="wg-equipment" text-anchor="start"');

/** Note attached to route flight-level airspace floors (drawn at 960 hPa, ISA −20 °C). */
export const FL_FLOOR_NOTE = 'conservative floor (960 hPa)';
interface Zone { readonly tag: string; readonly nogo: boolean; readonly caution?: boolean; readonly floor: number | null; readonly ceiling: number | null; readonly flFloor?: boolean }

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
function chip(lines: readonly string[], nogo: boolean, caution: boolean, hot: boolean, unknown: boolean, y: number, fl?: boolean): string {
  const width = Math.max(...lines.map(tagWidth)), height = TAG_SIZE + 3 + (lines.length - 1) * ROW;
  return `<g class="wg-as-tag"${nogo ? ' data-nogo=""' : caution ? ' data-caution=""' : ''}${hot ? ' data-hot=""' : ''}${unknown ? ' data-unknown=""' : ''}>${fl ? `<title>${FL_FLOOR_NOTE}</title>` : ''}<rect x="0" y="${fmt(y - TAG_SIZE)}" width="${fmt(width)}" height="${fmt(height)}" rx="2"/>`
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
 * The route's airspace in two layers, both drawn over the climb dome and under the terrain: `shade`, a diagonally
 * hatched volume per stretch (stronger from the ground and for no-go), and `line`, each volume's own `[floor, ceiling]`
 * perimeter (vertical walls closing the volume, solid floor above ground, dashed ceiling below the plot top).
 * `lowestGround` is the lowest ground over a stretch, m MSL: zones topped under it are skipped, and floors at or under
 * it count as surface.
 */
export function routeAirspaceMarkup(scale: WindgramScale, x: (atM: number) => number, airspace: readonly RouteAirspace[],
  lowestGround: (fromM: number, toM: number) => number = () => NaN, right = Infinity): { shade: string; line: string } {
  // Draw lower-rank volumes first so higher-rank boundaries paint on top where zones overlap.
  const boxes = shown(scale, airspace)
    .map(zone => ({ zone, groundM: lowestGround(zone.fromM, zone.toM) }))
    .filter(({ zone, groundM }) => !(zone.ceilingM !== null && Number.isFinite(groundM) && zone.ceilingM <= groundM))
    .sort((a, b) => byRank(b.zone.kind, a.zone.kind) || (b.zone.floorM ?? -Infinity) - (a.zone.floorM ?? -Infinity));
  const shade = boxes.map(({ zone, groundM }) => {
    const box = routeBoxRect(scale, x, zone), nogo = isNoGo(zone), caution = isCaution(zone);
    const kind = nogo ? 'nogo' : caution ? 'caution' : 'ctl';
    return `<rect x="${fmt(box.x)}" y="${fmt(box.y)}" width="${fmt(box.width)}" height="${fmt(box.height)}" fill="url(#route-section-airspace-${kind})" class="wg-as wg-as-shade"${nogo ? ' data-nogo=""' : caution ? ' data-caution=""' : ''}${surface(scale, zone, groundM) ? ' data-surface=""' : ''}/>`;
  }).join('');
  const line = boxes.map(({ zone, groundM }) => {
    const box = routeBoxRect(scale, x, zone), x0 = box.x, x1 = box.x + box.width, top = box.y, bottom = box.y + box.height;
    const nogo = isNoGo(zone), caution = isCaution(zone), inside = surface(scale, zone, groundM);
    const sides = `M${fmt(x0)} ${fmt(bottom)}V${fmt(top)}M${fmt(x1)} ${fmt(bottom)}V${fmt(top)}`;
    const floorPath = !inside && bottom > scale.top && bottom < scale.bottom ? `M${fmt(x0)} ${fmt(bottom)}H${fmt(x1)}` : '';
    const ceilPath = zone.ceilingM !== null && top > scale.top && top < scale.bottom ? `M${fmt(x0)} ${fmt(top)}H${fmt(x1)}` : '';
    const halo = floorPath || ceilPath ? `<path d="${floorPath}${ceilPath}" class="wg-as-halo"/>` : '';
    const floor = floorPath ? `<path d="${floorPath}" class="wg-as-line" data-floor=""/>` : '';
    const ceil = ceilPath ? `<path d="${ceilPath}" class="wg-as-line" data-ceiling=""/>` : '';
    return `<g class="wg-as"${nogo ? ' data-nogo=""' : caution ? ' data-caution=""' : ''}>${halo}<path d="${sides}" class="wg-as-line"/>${floor}${ceil}</g>`;
  }).join('');
  const labels: { x: number; y: number }[] = [];
  function label(at: number, top: number, code: string) {
    const width = 32, height = 12, left = Math.max(x(0), Math.min(at, right - width));
    const base = Math.min(top + height, scale.bottom - 2);
    for (const y of [base, base + height, base - height]) {
      if (y < scale.top + height || y > scale.bottom - 2) continue;
      if (labels.some(p => Math.abs(left - p.x) < width && Math.abs(y - p.y) < height)) continue;
      labels.push({ x: left, y });
      return equipmentLabel(left, y, code);
    }
    return '';
  }
  const equipment = airspace.map(zone => {
    const code = zone.equipment;
    if (!code || (zone.floorM ?? -Infinity) >= scale.topM || (zone.ceilingM ?? Infinity) <= scale.floorM) return '';
    return (zone.spans ?? [[zone.fromM, zone.toM]]).map(([fromM, toM]) => {
      const box = routeBoxRect(scale, x, { ...zone, fromM, toM });
      if (box.width <= 0 || box.height <= 0) return '';
      const known = zone.floorM ?? zone.ceilingM;
      const outline = zone.terrainMissing
        ? known === null ? '' : `<path class="wg-as-line" data-ceiling="" d="M${fmt(box.x)} ${fmt(rawY(scale, known))}h${fmt(box.width)}"/>`
        : `<rect class="wg-as-line" data-ceiling="" x="${fmt(box.x)}" y="${fmt(box.y)}" width="${fmt(box.width)}" height="${fmt(box.height)}"/>`;
      return `<g class="wg-as"><title>${escapeMarkup(zone.tag)}</title>${outline}${label(box.x, box.y, code)}</g>`;
    }).join('');
  }).join('');
  return { shade, line: equipment + line };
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
    if ((zone.spans ?? [[zone.fromM, zone.toM]]).some(([a, b]) => a < toM && fromM < b) && (!seen || (zone.floorM ?? -Infinity) < (seen.floorM ?? -Infinity))) lowest.set(zone.tag, zone);
  }
  return ordered(scale, [...lowest.values()].map(zone => ({
    tag: zone.tag, nogo: isNoGo(zone), caution: isCaution(zone), floor: zone.floorM, ceiling: zone.ceilingM, flFloor: zone.flFloor ?? /(?:^| )FL\d+$/.test(zone.tag)
  })));
}

/** The airspace over the point in `hour` (flight levels at its pressure), in readout order. */
export function pointZonesAt(scale: WindgramScale, airspace: readonly ChartAirspace[], hour: PublishedForecastHour | undefined) {
  return ordered(scale, airspace.map(zone => ({
    tag: zone.tag, nogo: isNoGo(zone), caution: isCaution(zone), floor: boundary(zone, zone.floor, hour), ceiling: boundary(zone, zone.ceiling, hour)
  })));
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
    const chips: { lines: string[]; nogo: boolean; caution: boolean; hot: boolean; unknown: boolean; fl?: boolean }[] = [];
    let used = 0;
    for (const zone of list) {
      const wrapped = wrap(`${zone.above ? '▲ ' : ''}${zone.tag}`, fits);
      if (chips.length && used + wrapped.length > lines) break;
      const kept = wrapped.slice(0, lines - used);
      // Out of room inside the first name: its last line kept ends in an ellipsis.
      if (kept.length < wrapped.length) kept[kept.length - 1] = `${kept.at(-1)!.slice(0, fits - 1)}…`;
      chips.push({ lines: kept, nogo: zone.nogo, caution: Boolean(zone.caution), hot: zone.tag === hot, unknown: zone.tag === UNKNOWN_TAG, fl: zone.flFloor });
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
  const markup = chips.map(item => { const at = row; row += item.lines.length; return chip(item.lines, item.nogo, item.caution, item.hot, item.unknown, top + 2 + at * ROW + TAG_SIZE, item.fl); }).join('');
  return { markup, height: height ? height * ROW + 2 : 0 };
}
