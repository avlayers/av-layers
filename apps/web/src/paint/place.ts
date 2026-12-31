/** The ground and the air for the pictures of a place, cached. */
import { valueOf } from '@av/feed';
import { boxAround, GROUND_AROUND, GROUND_CELL, type Spot } from '@av/pilot';
import { readAt, readDay, valleyOf, type Air, type Day, type Hour, type Place } from '@av/air';
import { Cache } from '@av/air/cache';
import { isNum } from '@av/air/math';
import { dayHours, DAYS, feed, format, hourAt, hourOf, isAbove, msOf, noonOf, weekOf, zonesOver } from '@av/state';
import { limitsAround, noHour, placeFor, zoneWords } from '@av/charts';

/* ---- the ground ---- */
/** The ground of the forecast, m, which is about as low as the valley: the same at every hour, also where another model takes over. */
const lowGround = (spot: Spot): number | undefined =>
  Array.from({ length: DAYS }, (_, day) => hourAt(spot, noonOf(day))?.ground).find(isNum);
const places = new Cache<string, Place>(60);
export function placeOf(spot: Spot): Place {
  const relief = valueOf(feed().relief(boxAround(spot.at, GROUND_AROUND), GROUND_CELL));
  const zones = valueOf(zonesOver(spot.at)) ?? [];
  const { name, alt, faces, flat, sectors, guessed } = spot;
  const valley = relief || flat ? alt : (lowGround(spot) ?? alt);
  const airspace = zones.map(zone => {
    const [from, to] = limitsAround(zone, spot);
    return {
      name: zone.name,
      kind: zone.kind,
      from,
      to,
      label: zoneWords(format(), zone, [from, to], false, isAbove(spot))
    };
  });
  const key = [name, alt, faces, flat, sectors, guessed, valley, JSON.stringify(airspace)].join('|');
  const make = (): Place => ({ ...placeFor(spot, relief ?? null, valley), airspace });
  return places.of(spot.id, make, [key, relief]);
}

/* ---- the air ---- */
function missing(spot: Spot, t: number): Hour {
  return noHour(msOf(t), hourOf(t), Math.round(valleyOf(placeOf(spot))));
}
/** The air at a launch, its rain, sleet or snow judged in the air 2 m above it. */
export const airOf = (spot: Spot, t: number): Air => readAt(hourAt(spot, t) ?? missing(spot, t), spot.alt);

const days = new Cache<string, Day>(20);
export function airOfDay(spot: Spot, day: number): Day {
  const midnight = day * 24;
  const hourOn = (t: number): Hour => hourAt(spot, t) ?? missing(spot, t);
  const make = (): Day =>
    readDay(
      dayHours().map(hour => hourOn(midnight + hour)),
      spot.alt
    );
  /* by date, because the number of a day changes at midnight */
  return days.of(`${spot.id}|${msOf(midnight)}`, make, [valueOf(weekOf(spot)), dayHours(), spot.alt]);
}
