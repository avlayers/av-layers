/** Example skies: twenty days the site was tested with, eight of them real, and a set of rare cases. They come with the first look at the guide. */
import {
  paintDay,
  paintWind,
  readDay,
  type Air,
  type Day,
  type Frame,
  type Hour,
  type Limits,
  type Place,
  type Storm
} from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { U } from '../core/world.ts';
import { skyGradient } from '../paint/text.ts';
import file from './skies.json?url';

/** One hour as `scripts/skies.ts` packs it. The order of the numbers is the contract between the two. */
type Packed = readonly [
  hour: number,
  ground: number,
  span: number,
  outlook: number,
  temp: number | null,
  dew: number | null,
  u: number | null,
  v: number | null,
  gust: number | null,
  rain: number | null,
  storm: Storm | null,
  cape: number | null,
  sight: number | null,
  all: number | null,
  low: number | null,
  mid: number | null,
  high: number | null,
  lowTop: number,
  midTop: number,
  top: number | null,
  climb: number | null,
  base: number | null,
  cloudTop: number | null,
  clouds: Hour['lift']['clouds'],
  levels: readonly (number | null)[]
];
interface Sky {
  readonly id: string;
  readonly name: string;
  readonly real: boolean;
  readonly lat: number;
  readonly lon: number;
  readonly at: number;
  readonly hours: readonly Packed[];
}
export interface View {
  readonly from?: number;
  readonly to?: number;
  readonly up?: number;
  readonly limits?: Limits;
  readonly valley?: readonly number[];
  readonly pale?: boolean;
  readonly key?: string;
}
interface Paper extends View {
  readonly w: number;
  readonly h: number;
  readonly detail?: 0 | 1 | 2;
  readonly barbs?: readonly number[];
}

const by = new Map<string, Sky>();
const days = new Map<string, Day>();
const places = new Map<string, Place>();
const drawn = new Map<string, string>();
let list: readonly Sky[] | null = null;
let asked: Promise<void> | null = null;
export const skies = (): readonly Sky[] | null => list;
export const loadSkies = (): Promise<void> =>
  (asked ??= fetch(file)
    .then(answer => answer.json() as Promise<readonly Sky[]>)
    .then(all => {
      list = all;
      for (const sky of all) by.set(sky.id, sky);
    })
    .catch(() => {
      asked = null;
    }));

const part = (v: number | null, k: number): number | null => (v === null ? null : v / k);
function open(sky: Sky, packed: Packed): Hour {
  const [
    hour,
    ground,
    span,
    outlook,
    temp,
    dew,
    u,
    v,
    gust,
    rain,
    storm,
    cape,
    sight,
    all,
    low,
    mid,
    high,
    lowTop,
    midTop,
    top,
    climb,
    base,
    cloudTop,
    clouds,
    L
  ] = packed;
  const levels: Hour['levels'][number][] = [];
  for (let i = 0; i < L.length; i += 6)
    levels.push({
      z: ground + L[i]!,
      temp: part(L[i + 1]!, 10),
      dew: part(L[i + 2]!, 10),
      u: part(L[i + 3]!, 10),
      v: part(L[i + 4]!, 10),
      up: part(L[i + 5]!, 100)
    });
  return {
    at: sky.at + hour * 3_600_000,
    hour,
    span,
    outlook: !!outlook,
    ground,
    pressure: null,
    temp: part(temp, 10),
    dew: part(dew, 10),
    u: part(u, 10),
    v: part(v, 10),
    gust: part(gust, 10),
    rain: part(rain, 10),
    storm,
    risks: null,
    cape: part(cape, 0.1),
    sight: part(sight, 0.01),
    cover: { all: part(all, 100), low: part(low, 100), mid: part(mid, 100), high: part(high, 100) },
    bands: { low: ground + lowTop, mid: ground + midTop },
    lift: { top, climb: part(climb, 100), base, cloudTop, clouds },
    levels
  };
}
const dayOf = (id: string): Day => {
  let day = days.get(id);
  if (!day) {
    const sky = by.get(id)!;
    days.set(id, (day = readDay(sky.hours.map(hour => open(sky, hour)))));
  }
  return day;
};
/** A plain hill for all of them: launch 700 m above the landing. */
function placeOf(id: string): Place {
  let place = places.get(id);
  if (!place) {
    const { ground } = dayOf(id).airs[0]!.hour;
    const { lat, lon } = by.get(id)!;
    place = {
      name: '',
      lat,
      lon,
      kind: 'slope',
      launch: ground + 720,
      landing: ground + 20,
      faces: 180,
      front: Array.from(
        { length: 41 },
        (_, i) => [-2600 * (1 - i / 40), ground + 20 + 700 * Math.max(0, (i / 40 - 0.24) / 0.76) ** 1.25] as const
      ),
      back: Array.from(
        { length: 21 },
        (_, i) => [i * 60, ground + 720 + 160 * Math.sin((i / 20) * Math.PI * 0.8)] as const
      )
    };
    places.set(id, place);
  }
  return place;
}
const LOOSE: Limits = { wind: 60, gust: 70, land: 60 };
const FOOT = 9;
function frameOf(
  id: string,
  { w, h, from = 5.5, to = 20.5, up = 3400, detail = 2, limits = LOOSE, valley, key = id }: Paper
): Frame {
  const lo = dayOf(id).airs[0]!.hour.ground;
  const hi = lo + up;
  const floor = h - FOOT;
  return {
    id: `g${key.replace(/\W/g, '')}`,
    x: hour => ((hour - from) / (to - from)) * w,
    y: z => floor - ((z - lo) / (hi - lo)) * (floor - 6),
    from,
    to,
    lo,
    hi,
    floor,
    detail,
    limits,
    ...(valley ? { valley } : {})
  };
}
/** One example as SVG, `w` by `h`. */
export function paintSky(id: string, paper: Paper): string {
  const { w, h, barbs, pale, key = id, detail } = paper;
  const name = [key, w, h, detail, barbs, U().units.wind, paper.limits?.wind].join();
  let art = drawn.get(name);
  if (art === undefined) {
    const frame = frameOf(id, paper);
    const day = dayOf(id);
    const place = placeOf(id);
    let inner = paintDay(day, place, frame);
    if (barbs)
      inner += paintWind(day, place, frame, {
        hours: barbs,
        heights: [0.12, 0.37, 0.62, 0.87].map(share => frame.lo + share * (frame.hi - frame.lo)),
        style: 'barb',
        unit: v => Number(U().wind(v))
      });
    if (pale) inner += `<rect width="${w}" height="${h}" fill="var(--wm-sky-low)" fill-opacity=".3"/>`;
    art = `<defs>${skyGradient(`${frame.id}-sky`)}</defs><rect width="${w}" height="${h}" fill="url(#${frame.id}-sky)"/>${inner}<rect y="${f(frame.floor)}" width="${w}" height="${f(h - frame.floor + 1)}" fill="var(--wm-ground)"/>`;
    if (drawn.size > 160) drawn.clear();
    drawn.set(name, art);
  }
  return art;
}
/** The air under a finger on a picture: `u` across, `v` down, both 0 to 1. */
export function airAt(
  id: string,
  paper: Paper,
  u: number,
  v: number
): { readonly hour: number; readonly air: Air; readonly z: number } {
  const { from, to, lo, hi, floor } = frameOf(id, paper);
  const hour = clamp(from + u * (to - from), from, to);
  const air = dayOf(id).airs.reduce((a, b) => (Math.abs(b.hour.hour - hour) < Math.abs(a.hour.hour - hour) ? b : a));
  return { hour, air, z: Math.max(lo, lo + ((floor - v * paper.h) / (floor - 6)) * (hi - lo)) };
}
/** Things that are drawn as another thing's special case. */
const DRAWN_AS: Readonly<Partial<Record<string, string>>> = {
  cold: 'lid',
  spread: 'heap',
  tower: 'heap',
  dry: 'storm'
};
/** Where the finger points before anybody touches the picture: at the thing it is about. */
export function spotOf(id: string, paper: Paper, topic: string): { readonly u: number; readonly v: number } {
  const frame = frameOf(id, paper);
  const { from, to, lo, hi } = frame;
  const day = dayOf(id);
  const kind = DRAWN_AS[topic] ?? topic;
  const thing = day.things
    .filter(one => one.kind === kind && one.hours.some(hour => hour > from && hour < to) && one.lo[0]! < hi)
    .sort((a, b) => b.hours.length - a.hours.length)[0];
  let hour = (from + to) / 2;
  let z = lo + (hi - lo) * 0.55;
  if (thing) {
    const seen = thing.hours.map((q, i) => [q, i] as const).filter(([q]) => q > from && q < to);
    const [q, i] = seen[Math.floor(seen.length * (topic === 'cold' || topic === 'fog' ? 0.4 : 0.55))]!;
    hour = q;
    z =
      topic === 'lift'
        ? thing.lo[i]! + (thing.hi[i]! - thing.lo[i]!) * 0.6
        : (Math.max(thing.lo[i]!, lo) + Math.min(thing.hi[i]!, hi)) / 2;
  } else if (topic === 'freeze') {
    const air = day.airs[day.airs.length >> 1]!;
    hour = air.hour.hour;
    z = air.freeze ?? z;
  }
  return { u: clamp((hour - from) / (to - from), 0.03, 0.97), v: clamp(frame.y(z) / paper.h, 0.03, 0.95) };
}
