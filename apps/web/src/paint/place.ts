/** The ground and the air for the pictures of a place, cached. */
import { valueOf } from '@av/feed';
import { boxAround, groundCut, latLon, limitsOver, strainOver, type Relief, type Spot } from '@av/pilot';
import { read, readDay, type Air, type Day, type Hour, type Place, type Strain } from '@av/sky';
import { zonesOver } from '../core/airspace.ts';
import { msOf } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { hourAt, landingAt, weekOf } from '../core/forecast.ts';
import { limitsNow } from '../core/limits.ts';
import { hourOf, HOURS, noonOf } from '../core/time.ts';

/* ---- the ground ---- */
/** How far around a launch the ground is read, m, and how fine, m. */
const AROUND = 6500;
const GRID = 75;
/** Level ground, until the heights have loaded. */
const level = (alt: number): Pick<Place, 'front' | 'back'> => ({
  front: [
    [-2500, alt],
    [0, alt]
  ],
  back: [
    [0, alt],
    [900, alt]
  ]
});
const MAX_PLACES = 60;
const places = new Map<string, { readonly key: string; readonly relief: Relief | null; readonly value: Place }>();
export function placeOf(spot: Spot): Place {
  const landing = valueOf(landingAt(spot));
  const relief = valueOf(feed().relief(boxAround(spot.at, AROUND), GRID));
  const zones = valueOf(zonesOver(spot.at)) ?? [];
  const { name, alt, faces, flat } = spot;
  const airspace = zones.map(zone => {
    const [from, to] = limitsOver(zone, spot.alt);
    return { name: zone.name, kind: zone.kind, from, to };
  });
  const key = [name, alt, faces, flat, landing?.name, landing?.alt, JSON.stringify(airspace)].join('|');
  const held = places.get(spot.id);
  if (held?.key === key && held.relief === relief) return held.value;
  const cut = relief && !flat ? groundCut(relief, spot, landing?.at ?? null) : null;
  const value: Place = {
    name,
    ...latLon(spot.at),
    kind: flat ? 'field' : 'slope',
    launch: alt,
    landing: flat ? null : (landing?.alt ?? null),
    faces,
    ...(cut ?? level(alt)),
    airspace
  };
  if (places.size > MAX_PLACES) places.clear();
  places.set(spot.id, { key, relief, value });
  return value;
}

/* ---- the air ---- */
/** An hour without a forecast: every value is missing, so drawings show a gap. */
const noHour = (at: number, hour: number, ground: number): Hour => ({
  at,
  hour,
  ground,
  rough: false,
  pressure: null,
  temp: null,
  dew: null,
  u: null,
  v: null,
  gust: null,
  rain: null,
  storm: null,
  risks: null,
  cape: null,
  stars: null,
  sight: null,
  cover: { all: null, low: null, mid: null, high: null },
  bands: { low: 2400, mid: 6000 },
  lift: { top: null, climb: null, base: null, cloudTop: null, clouds: null },
  levels: []
});
function missing(spot: Spot, t: number): Hour {
  const valley = Math.min(...placeOf(spot).front.map(([, z]) => z));
  return noHour(msOf(t), hourOf(t), Math.round(valley));
}
/** Whether the forecast reaches the middle of a day. */
export const dayHeld = (spot: Spot, day: number): boolean => !!hourAt(spot, noonOf(day));

export const airOf = (spot: Spot, t: number): Air => read(hourAt(spot, t) ?? missing(spot, t));

/** Days of the current week of a place. A new week empties it. */
let days: { readonly week: unknown; readonly read: Map<string, Day> } = { week: null, read: new Map() };
export function airOfDay(spot: Spot, day: number): Day {
  const week = valueOf(weekOf(spot));
  if (days.week !== week) days = { week, read: new Map() };
  const key = [spot.id, day].join('|');
  const held = days.read.get(key);
  if (held) return held;
  const made = readDay(HOURS.map(hour => hourAt(spot, day * 24 + hour) ?? missing(spot, day * 24 + hour)));
  days.read.set(key, made);
  return made;
}

/** Wind at any height over a place beside the pilot's limits. */
export function strainAt(spot: Spot): Strain {
  const { launch, landing } = placeOf(spot);
  return strainOver(limitsNow(), launch, landing);
}
