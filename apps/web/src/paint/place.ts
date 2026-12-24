/** The ground and the air a picture is drawn from, kept while a place stays open. */
import { valueOf, type Choice } from '@av/feed';
import { groundCut, latLon, metresPerUnit, type Spot } from '@av/pilot';
import { read, readDay, type Air, type Day, type Hour, type Limits, type Place } from '@av/sky';
import { chosen, feed, landingAt, weekOf, zonesAt } from '../core/world.ts';
import { hourOf, HOURS } from '../core/time.ts';
import { S } from '../core/state.ts';

/** An hour nobody has: every value missing, so a drawing shows a gap and not calm air. */
const noHour = (at: number, hour: number, ground: number): Hour => ({
  at,
  hour,
  ground,
  span: 1,
  outlook: false,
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
  sight: null,
  cover: { all: null, low: null, mid: null, high: null },
  bands: { low: 2400, mid: 6000 },
  lift: { top: null, climb: null, base: null, cloudTop: null, clouds: null },
  levels: []
});

/** A flat stand-in while the heights of the ground are on their way. */
const PLAIN = {
  front: [
    [-2500, 0],
    [0, 0]
  ],
  back: [
    [0, 0],
    [900, 0]
  ]
} as const;
const places = new Map<string, { readonly key: string; readonly value: Place }>();
export function placeOf(spot: Spot): Place {
  const landing = valueOf(landingAt(spot));
  const reach = 6500 / metresPerUnit(spot.at[1]);
  const [x, y] = spot.at;
  const relief = valueOf(feed().relief([x - reach, y - reach, x + reach, y + reach], 75));
  const zones = zonesAt(spot.at);
  const key = `${landing?.name ?? ''}|${relief ? 1 : 0}|${zones.length}|${spot.name}`;
  const held = places.get(spot.id);
  if (held?.key === key) return held.value;
  const cut = relief && !spot.flat ? groundCut(relief, spot, landing?.at ?? null) : null;
  const level = (line: readonly (readonly [number, number])[]) => line.map(([m]) => [m, spot.alt] as const);
  const value: Place = {
    name: spot.name,
    ...latLon(spot.at),
    kind: spot.flat ? 'field' : 'slope',
    launch: spot.alt,
    landing: spot.flat ? null : (landing?.alt ?? null),
    faces: spot.faces,
    front: cut?.front ?? level(PLAIN.front),
    back: cut?.back ?? level(PLAIN.back),
    airspace: zones.map(zone => ({ name: zone.name, kind: zone.kind, from: zone.low, to: zone.high }))
  };
  if (places.size > 60) places.clear();
  places.set(spot.id, { key, value });
  return value;
}

/** The sun stands where it stands, whether or not anybody knows the weather. */
const momentAt = (spot: Spot, t: number): number => feed().clock(spot).ms(t);
const lowest = (place: Place): number => Math.round(Math.min(...place.front.map(([, z]) => z)));
export function hourAt(spot: Spot, t: number, choice: Choice = chosen()): Hour | null {
  return valueOf(weekOf(spot, choice))?.at(t) ?? null;
}
const airs = new WeakMap<Hour, Air>();
/** What the air does in one hour; an hour without a forecast reads as all gaps. */
export function airOf(spot: Spot, t: number, choice: Choice = chosen()): Air {
  const hour = hourAt(spot, t, choice) ?? noHour(momentAt(spot, t), hourOf(t), lowest(placeOf(spot)));
  let air = airs.get(hour);
  if (!air) airs.set(hour, (air = read(hour)));
  return air;
}

let days = new Map<string, Day>();
let week: unknown = null;
export function dayOf(spot: Spot, day: number, choice: Choice = chosen()): Day {
  const now = valueOf(weekOf(spot, choice));
  if (now !== week) {
    days = new Map();
    week = now;
  }
  const key = `${spot.id}|${day}|${choice.model}|${choice.before ?? 0}`;
  let made = days.get(key);
  if (!made)
    days.set(
      key,
      (made = readDay(
        HOURS.map(
          hour => now?.at(day * 24 + hour) ?? noHour(momentAt(spot, day * 24 + hour), hour, lowest(placeOf(spot)))
        )
      ))
    );
  return made;
}
export const skyLimits = (): Limits => ({ wind: S.limits.wind, gust: S.limits.gust, land: S.limits.land });
/** Whether the forecast reaches the middle of a day. */
export const dayHeld = (spot: Spot, day: number): boolean => hourAt(spot, day * 24 + 13) !== null;
