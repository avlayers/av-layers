/** The ground and the air a picture is drawn from, kept while a place stays open. */
import { valueOf, type Choice } from '@av/feed';
import { boxAround, groundCut, latLon, MOST, roomOver, type Spot } from '@av/pilot';
import { read, readDay, type Air, type Day, type Hour, type Limits, type Place } from '@av/sky';
import { S } from '../core/state.ts';
import { hourOf, HOURS } from '../core/time.ts';
import { chosen, feed, landingAt, weekOf, zonesOver } from '../core/world.ts';

/* ---- the ground ---- */
/** How far around a launch the ground is read, m, and how fine, m. */
const AROUND = 6500;
const GRID = 75;
/** Stands in while the heights of the ground are on their way: level from the valley to behind the launch. */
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
const MOST_PLACES = 60;
const places = new Map<string, { readonly key: string; readonly value: Place }>();
export function placeOf(spot: Spot): Place {
  const landing = valueOf(landingAt(spot));
  const relief = valueOf(feed().relief(boxAround(spot.at, AROUND), GRID));
  const zones = valueOf(zonesOver(spot.at)) ?? [];
  const { name, alt, faces, flat } = spot;
  const airspace = zones.map(zone => {
    const [from, to] = roomOver(zone, spot.alt);
    return { name: zone.name, kind: zone.kind, from, to };
  });
  const key = [name, alt, faces, flat, landing?.name, landing?.alt, !!relief, JSON.stringify(airspace)].join('|');
  const held = places.get(spot.id);
  if (held?.key === key) return held.value;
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
  if (places.size > MOST_PLACES) places.clear();
  places.set(spot.id, { key, value });
  return value;
}

/* ---- the air ---- */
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
/** The sun stands where it stands, whether or not anybody knows the weather. */
function missing(spot: Spot, t: number): Hour {
  const valley = Math.min(...placeOf(spot).front.map(([, z]) => z));
  return noHour(feed().clock(spot).ms(t), hourOf(t), Math.round(valley));
}
export const hourAt = (spot: Spot, t: number, choice: Choice = chosen()): Hour | null =>
  valueOf(weekOf(spot, choice))?.at(t) ?? null;
/** Whether the forecast reaches the middle of a day. */
export const dayHeld = (spot: Spot, day: number): boolean => hourAt(spot, day * 24 + 13) !== null;

const airs = new WeakMap<Hour, Air>();
/** What the air does in one hour; an hour without a forecast reads as all gaps. */
export function airOf(spot: Spot, t: number, choice: Choice = chosen()): Air {
  const hour = hourAt(spot, t, choice) ?? missing(spot, t);
  const held = airs.get(hour);
  if (held) return held;
  const made = read(hour);
  airs.set(hour, made);
  return made;
}

/** Days as read out of one week of one place; a new week starts over. */
let days: { readonly week: unknown; readonly read: Map<string, Day> } = { week: null, read: new Map() };
export function dayOf(spot: Spot, day: number, choice: Choice = chosen()): Day {
  const week = valueOf(weekOf(spot, choice));
  if (days.week !== week) days = { week, read: new Map() };
  const key = [spot.id, day, choice.model, choice.before ?? 0].join('|');
  const held = days.read.get(key);
  if (held) return held;
  const made = readDay(HOURS.map(hour => week?.at(day * 24 + hour) ?? missing(spot, day * 24 + hour)));
  days.read.set(key, made);
  return made;
}

/** What the drawings compare the wind with. */
export const skyLimits = (): Limits => {
  const { wind, gust, land } = S.limits;
  return { wind, gust, land, most: MOST.wind };
};
