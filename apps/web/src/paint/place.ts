/** The ground and the air for the pictures of a place, cached. */
import { valueOf } from '@av/feed';
import { boxAround, groundCut, latLon, strainOver, type Spot } from '@av/pilot';
import { read, readDay, valleyOf, type Air, type Day, type Hour, type Place, type Strain } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { zonesOver } from '../core/airspace.ts';
import { msOf } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { hourAt, landingAt, weekOf } from '../core/forecast.ts';
import { limitsNow } from '../core/limits.ts';
import { dayHours, hourOf, noonOf } from '../core/time.ts';
import { limitsAround } from './zones.ts';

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
const places = new Cache<string, Place>(60);
export function placeOf(spot: Spot): Place {
  const landing = valueOf(landingAt(spot));
  const relief = valueOf(feed().relief(boxAround(spot.at, AROUND), GRID));
  const zones = valueOf(zonesOver(spot.at)) ?? [];
  const { name, alt, faces, flat, sectors, guessed } = spot;
  const airspace = zones.map(zone => {
    const [from, to] = limitsAround(zone, spot);
    return { name: zone.name, kind: zone.kind, from, to };
  });
  const key = [name, alt, faces, flat, sectors, guessed, landing?.name, landing?.alt, JSON.stringify(airspace)].join(
    '|'
  );
  const make = (): Place => ({
    name,
    ...latLon(spot.at),
    kind: flat ? 'field' : 'slope',
    launch: alt,
    landing: flat ? null : (landing?.alt ?? null),
    faces,
    ...(flat ? {} : { sectors, guessed }),
    ...((relief && !flat && groundCut(relief, spot, landing?.at ?? null)) || level(alt)),
    airspace
  });
  return places.of(spot.id, make, [key, relief]);
}

/* ---- the air ---- */
/** An hour without a forecast: every value is missing, so drawings show a gap. */
const noHour = (at: number, hour: number, ground: number): Hour => ({
  at,
  hour,
  validAt: at,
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
  return noHour(msOf(t), hourOf(t), Math.round(valleyOf(placeOf(spot))));
}
/** Whether the forecast reaches the middle of a day. */
export const dayHeld = (spot: Spot, day: number): boolean => !!hourAt(spot, noonOf(day));

export const airOf = (spot: Spot, t: number): Air => read(hourAt(spot, t) ?? missing(spot, t));

const days = new Cache<string, Day>(20);
export function airOfDay(spot: Spot, day: number): Day {
  const midnight = day * 24;
  const hourOn = (t: number): Hour => hourAt(spot, t) ?? missing(spot, t);
  const make = (): Day => readDay(dayHours().map(hour => hourOn(midnight + hour)));
  /* by date, because the number of a day changes at midnight */
  return days.of(`${spot.id}|${msOf(midnight)}`, make, [valueOf(weekOf(spot)), dayHours()]);
}

/** Wind at any height over a place beside the pilot's limits. */
export function strainAt(spot: Spot): Strain {
  const { launch, landing } = placeOf(spot);
  return strainOver(limitsNow(), launch, landing);
}
