/** The ground and the air for the pictures of a place, cached. */
import { valueOf } from '@av/feed';
import { boxAround, GROUND_CELL, groundCut, latLon, type Spot } from '@av/pilot';
import { read, readDay, valleyOf, type Air, type Day, type Hour, type Place } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { isNum } from '@av/sky/math';
import { zonesOver } from '../core/airspace.ts';
import { msOf } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { hourAt, weekOf } from '../core/forecast.ts';
import { DAYS, dayHours, hourOf, noonOf } from '../core/time.ts';
import { limitsAround, zoneWords } from './zones.ts';

/* ---- the ground ---- */
/** How far around a launch the ground is read, m. */
const AROUND = 6500;
/** A launch over a valley at this height, until the heights of its ground have loaded. */
const slopeOver = (valley: number, alt: number): Pick<Place, 'front' | 'back'> => ({
  front: [
    [-2500, Math.min(valley, alt)],
    [0, alt]
  ],
  back: [
    [0, alt],
    [900, alt]
  ]
});
/** The ground of the forecast, m, which is about as low as the valley: the same at every hour, also where another model takes over. */
const lowGround = (spot: Spot): number | undefined =>
  Array.from({ length: DAYS }, (_, day) => hourAt(spot, noonOf(day))?.ground).find(isNum);
const places = new Cache<string, Place>(60);
export function placeOf(spot: Spot): Place {
  const relief = valueOf(feed().relief(boxAround(spot.at, AROUND), GROUND_CELL));
  const zones = valueOf(zonesOver(spot.at)) ?? [];
  const { name, alt, faces, flat, sectors, guessed } = spot;
  const valley = relief || flat ? alt : (lowGround(spot) ?? alt);
  const airspace = zones.map(zone => {
    const [from, to] = limitsAround(zone, spot);
    return { name: zone.name, kind: zone.kind, from, to, label: zoneWords(zone, [from, to], false, spot) };
  });
  const key = [name, alt, faces, flat, sectors, guessed, valley, JSON.stringify(airspace)].join('|');
  const make = (): Place => ({
    name,
    ...latLon(spot.at),
    kind: flat ? 'field' : 'slope',
    launch: alt,
    faces,
    ...(flat ? {} : { sectors, guessed }),
    ...((relief && !flat && groundCut(relief, spot)) || slopeOver(valley, alt)),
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
  rough: null,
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
export const airOf = (spot: Spot, t: number): Air => read(hourAt(spot, t) ?? missing(spot, t));

const days = new Cache<string, Day>(20);
export function airOfDay(spot: Spot, day: number): Day {
  const midnight = day * 24;
  const hourOn = (t: number): Hour => hourAt(spot, t) ?? missing(spot, t);
  const make = (): Day => readDay(dayHours().map(hour => hourOn(midnight + hour)));
  /* by date, because the number of a day changes at midnight */
  return days.of(`${spot.id}|${msOf(midnight)}`, make, [valueOf(weekOf(spot)), dayHours()]);
}
