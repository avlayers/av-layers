// Airspace at one point: limit heights for an hour (shared by the Windgram's lines and the point card), and the zone
// the card's box shows. No markup, so the point session's chunk loads it alone.

import { METRES_PER_FOOT } from '@av/contracts/units';
import { FEET_PER_FL } from '@av/contracts/airspace';
import { ISA } from '@av/thermodynamics/constants';
import type { PointFrame, PointTerrain } from '@av/client';
import type { PublishedForecastHour } from './internal-meteo.ts';

/**
 * A limit, m: above sea level, or above the chart's ground (`agl`); a flight level (`fl`) at its standard pressure in each
 * hour's profile, else at `m`. `text` is how a chart's box prints it: `FL125`, `4000`, `1500 AGL`, `600m`.
 */
export interface ChartLimit { readonly m: number; readonly agl?: boolean; readonly fl?: number; readonly text: string }

/**
 * One airspace over the point: its tag (`CTR ANNECY D SFC–4000ft`), how it draws (`kind`), ICAO class letter or '', and
 * limits; a null floor is the surface, a null ceiling unlimited.
 */
export interface ChartAirspace {
  readonly equipment?: 'TMZ' | 'RMZ';
  readonly tag: string;
  /** Its name without its class and limits. */
  readonly name?: string;
  readonly kind: 'ctl' | 'radio' | 'nogo' | 'danger';
  readonly cls: string;
  readonly floor: ChartLimit | null;
  readonly ceiling: ChartLimit | null;
  /** Stands in for the airspace over a point whose tile failed to load: unknown, not clear. */
  readonly unknown?: true;
}

/** The tag of airspace that failed to load, and what a screen reader hears for any tag. */
export const UNKNOWN_TAG = '?';
export const zoneName = (tag: string) => tag === UNKNOWN_TAG ? 'airspace didn\'t load' : tag;
/** The airspace over a point whose tile failed to load: no lines; `?` under the Windgram's cursor and on the card. */
export const UNKNOWN_AIRSPACE: ChartAirspace = { tag: UNKNOWN_TAG, kind: 'ctl', cls: '', floor: null, ceiling: null, unknown: true };

/** Hard no-go airspace draws in the no-go hue. */
export const isNoGo = (zone: Pick<ChartAirspace, 'kind'>) => zone.kind === 'nogo';
/** Conditional / activity airspace draws in the caution hue with dashed boundaries. */
export const isCaution = (zone: Pick<ChartAirspace, 'kind'>) => zone.kind === 'danger';

/** What a limit's height needs from an hour: its pressure levels and its ground. */
type LimitHour = Pick<PublishedForecastHour, 'levels' | 'modelTerrainM' | 'fineTerrainM'>;

/** Height (m MSL) of flight level `fl`'s standard pressure in the hour's levels, or null where no two levels bracket it. */
export function flightLevelM(levels: readonly { readonly pressureHpa?: number | null; readonly heightM?: number | null }[], fl: number): number | null {
  const pressure = ISA.seaLevelHpa * (1 - ISA.lapseKPerM * fl * FEET_PER_FL * METRES_PER_FOOT / ISA.seaLevelK) ** ISA.pressureExponent;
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

/** The hour's ground, m: the site's fine terrain, else the model's; null without either. */
const groundOf = (hour: LimitHour | undefined) => hour?.fineTerrainM ?? hour?.modelTerrainM ?? null;

/** A limit's height in `hour`, m MSL. */
export function limitHeightM(limit: Omit<ChartLimit, 'text'>, hour: LimitHour | undefined): number {
  if (limit.fl !== undefined && hour) return flightLevelM(hour.levels, limit.fl) ?? limit.m;
  if (limit.agl) return limit.m + (groundOf(hour) ?? 0);
  return limit.m;
}

/** The site's fine terrain for a frame, m, or null where the site or the frame's lift is outside the model's domain. */
export function siteFineTerrainM(siteTerrain: PointTerrain | null | undefined, frame: PointFrame | undefined): number | null {
  if (siteTerrain?.status === 'outside-domain' || frame?.layers['usable-lift-msl']?.status === 'outside-domain') return null;
  return siteTerrain?.status === 'valid' && siteTerrain.elevationM !== null && Number.isFinite(siteTerrain.elevationM) ? siteTerrain.elevationM : null;
}

/** The point card's airspace: one zone, as a chart's box prints it. */
export interface CardAirspace {
  readonly equipment?: readonly { code: 'TMZ' | 'RMZ'; tag: string }[];
  /** The airspace failed to load: the card shows `?`. */
  readonly unknown?: true;
  readonly kind: ChartAirspace['kind'];
  readonly cls: string;
  /** The pilot is in it at the surface (or at launch). */
  readonly inside: boolean;
  /** Its ceiling and floor as published: `FL155`/`FL125`, `4000`/`SFC`. */
  readonly top: string;
  readonly bottom: string;
  /** Every counted airspace's tag, this one first, for the title. */
  readonly tags: readonly string[];
}

const RANK = { nogo: 0, ctl: 1, danger: 2, radio: 3 } as const;
/** Which kind wins where airspace overlaps: no-go, then controlled, then danger. */
export const byRank = (a: ChartAirspace['kind'], b: ChartAirspace['kind']) => RANK[a] - RANK[b];

/** Equipment and uncapped class F/G controlled zones stay outside the flight limit. */
export const limitsFlight = (kind: ChartAirspace['kind'], cls: string, unlimited: boolean) =>
  kind !== 'radio' && !(kind === 'ctl' && (cls === 'F' || cls === 'G') && unlimited);
const counts = (zone: ChartAirspace) => limitsFlight(zone.kind, zone.cls, !zone.ceiling);

/**
 * The airspace over a point in `hour`, standing on a launch at `launchM` or on the ground: the one you are in (no-go,
 * then controlled, then danger, then the lowest top), else the lowest floor above; null where none counts or the ground
 * is unknown.
 */
export function cardAirspace(airspace: readonly ChartAirspace[], hour: LimitHour | undefined, launchM?: number): CardAirspace | null {
  if (airspace.some(zone => zone.unknown)) return { unknown: true, kind: 'ctl', cls: '?', inside: false, top: '', bottom: '', tags: [] };
  const groundM = groundOf(hour);
  const standM = groundM === null ? null : Math.max(groundM, launchM ?? groundM);
  const equipment = airspace.flatMap(({ equipment, tag, ceiling }) =>
    equipment && (standM === null || !ceiling || limitHeightM(ceiling, hour) > standM) ? [{ code: equipment, tag }] : []);
  const limit = standM === null ? null : flightLimit(airspace, hour, standM);
  if (!equipment.length) return limit;
  return limit ? { ...limit, equipment } : { equipment, kind: 'radio', cls: '', inside: false, top: '', bottom: '', tags: [] };
}

function flightLimit(airspace: readonly ChartAirspace[], hour: LimitHour | undefined, standM: number): CardAirspace | null {
  const zones = airspace.filter(counts).map(zone => ({
    zone, floor: zone.floor ? limitHeightM(zone.floor, hour) : -Infinity, ceiling: zone.ceiling ? limitHeightM(zone.ceiling, hour) : Infinity
  })).filter(item => item.ceiling > standM);
  const inside = zones.filter(item => item.floor <= standM).sort((a, b) => byRank(a.zone.kind, b.zone.kind) || a.ceiling - b.ceiling)[0];
  const shown = inside ?? zones.toSorted((a, b) => a.floor - b.floor || byRank(a.zone.kind, b.zone.kind))[0];
  if (!shown) return null;
  const { kind, cls, floor, ceiling, tag } = shown.zone;
  return {
    kind, cls, inside: Boolean(inside), top: ceiling?.text ?? 'UNL', bottom: floor?.text ?? 'SFC',
    tags: [tag, ...zones.filter(item => item !== shown).map(item => item.zone.tag)]
  };
}

/** A point frame's hour as `cardAirspace` reads it: the same levels and ground the Windgram's chart hour takes. */
export function frameLimitHour(frame: PointFrame, siteTerrain: PointTerrain | null | undefined) {
  const profile = frame.profile;
  return { levels: profile?.status === 'valid' ? profile.levels : [], modelTerrainM: profile?.modelTerrainM ?? null, fineTerrainM: siteFineTerrainM(siteTerrain, frame) };
}
