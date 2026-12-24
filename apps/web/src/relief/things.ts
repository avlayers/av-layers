/** What stands in the 3D view: the mast of wind over the open place, lift over the launches, airspace as rooms, the line you fly, wind as streaks. */
import { bordersOf, valueOf } from '@av/feed';
import { arrow, band, FINE, quad, WHITE, type Color, type Corners, type Kit, type Vec3 } from '@av/map/relief';
import { latLon, windOver, type Blow, type Pos, type Spot } from '@av/pilot';
import { liftTone } from '@av/sky';
import { mix } from '@av/sky/math';
import { light, rgb } from '@av/tokens';
import { S } from '../core/state.ts';
import { feed, landingAt, weekOf } from '../core/world.ts';
import { launchesInView } from '../map/scene.tsx';
import { windNow } from '../map/fields.ts';
import { momentOf, windBetween } from '../paint/moment.ts';
import { zoneInk } from '../paint/picture.ts';
import { showers, type Weather } from './sky.ts';

type MarkKind = 'top' | 'base' | 'freeze' | 'wind' | 'cap' | 'gale';
/** Something on the mast or a stem that gets a number. `tip` tells to which side the wind blows. */
export interface HeightMark {
  readonly kind: MarkKind;
  readonly at: Vec3;
  readonly z: number;
  readonly tip?: Vec3;
  readonly speed?: number;
  readonly gust?: number | null;
  readonly tone?: 'care' | 'no' | undefined;
  readonly climb?: number;
  readonly id?: string;
}
interface Things {
  readonly flat: Corners;
  readonly free: Corners;
  readonly marks: HeightMark[];
  moves: boolean;
}

const shades = (hex: string): Color => {
  const [r, g, b] = /^#/.test(hex)
    ? rgb(hex)
    : ((hex.match(/\d+/g) ?? ['0', '0', '0']).map(Number) as [number, number, number]);
  return [r / 255, g / 255, b / 255];
};
const INK = shades(light.ink);
const PLAN = shades(light.plan);
const AMBER: Color = [0.78, 0.47, 0];
const RED = shades(light.no);
const RAIN: Color = [0.2, 0.38, 0.58];
const part = ({ speed, from }: Blow): readonly [number, number] => {
  const to = ((from + 180) * Math.PI) / 180;
  return [Math.sin(to) * speed, Math.cos(to) * speed];
};
const KMH = 3.6;
const CALM = 2 / KMH;
const HIGHEST = 4600;
const toneOf = (speed: number, gust = 0): 'care' | 'no' | undefined =>
  speed > S.limits.gust ? 'no' : speed > S.limits.wind || gust > S.limits.gust ? 'care' : undefined;
const inkOf = (tone: 'care' | 'no' | undefined): Color => (tone === 'no' ? RED : tone ? AMBER : INK);
/** The eye on launch stands a little over the ground. */
export const footOf = ({ world }: Kit, spot: Spot): number => Math.max(spot.alt, world.land(...spot.at));

/** A mast over the open place: the wind at every height in its true direction, and signs at the heights that matter. */
function mast({ flat, marks }: Things, kit: Kit, spot: Spot, t: number, { air }: Weather): void {
  const {
    world,
    axes: { z: back },
    zoom
  } = kit;
  const now = momentOf(spot, t);
  const foot = footOf(kit, spot);
  const lifts = now.climb >= 0.35;
  const top = Math.max(foot + 1200, lifts ? now.top + 350 : 0);
  const put = (z: number) => world.at(...spot.at, z);
  band(flat, put(foot), put(top), zoom * 0.0042, WHITE, 0.95, back);
  band(flat, put(foot), put(top), zoom * 0.0018, INK, 1, back);
  const step = top - foot > 2300 ? 500 : 400;
  const rows = [foot + 60];
  for (let z = Math.ceil((foot + 250) / step) * step; z < top - 60; z += step) rows.push(z);
  for (const z of rows) {
    const blow = windBetween(spot, z, t);
    if (!blow) continue;
    const wind = part(blow);
    const tone = toneOf(blow.speed);
    const at = put(z);
    if (blow.speed > CALM)
      arrow(flat, at, wind, zoom * (0.07 + 0.0024 * Math.min(blow.speed * KMH, 60)), inkOf(tone), back);
    marks.push({
      kind: 'wind',
      at,
      z,
      speed: blow.speed,
      tone,
      tip: [at[0] + wind[0] / (blow.speed || 1), at[1], at[2] - wind[1] / (blow.speed || 1)]
    });
  }
  if (lifts) {
    marks.push({ kind: 'top', at: put(now.top), z: now.top, climb: now.climb });
    band(flat, put(foot), put(now.top), zoom * 0.012, shades(liftTone(now.climb)), 0.5, back, zoom * 0.02);
  }
  if (now.base !== null && now.base > foot && now.base < top + 700)
    marks.push({ kind: 'base', at: put(now.base), z: now.base });
  if (air?.freeze && air.freeze > foot + 150 && air.freeze < top + 100)
    marks.push({ kind: 'freeze', at: put(air.freeze), z: air.freeze });
}
/** Standing on launch: the wind as one big arrow in front of you. */
function gale({ free, marks }: Things, { eye, axes: own }: Kit, spot: Spot, t: number, yaw: number): void {
  const now = momentOf(spot, t);
  const { wind, gust } = now;
  if (!wind) return;
  const at: Vec3 = [eye[0] - Math.sin(yaw) * 0.42, eye[1] - 0.085, eye[2] - Math.cos(yaw) * 0.42];
  const [east, north] = part(wind);
  const n = wind.speed || 1;
  const long = 0.08 + 0.0022 * Math.min(wind.speed * KMH, 50);
  const tone = toneOf(wind.speed, gust ?? 0);
  if (wind.speed > CALM)
    arrow(
      free,
      [at[0] - ((east / n) * long) / 2, at[1], at[2] + ((north / n) * long) / 2],
      [east, north],
      long,
      inkOf(tone),
      own.z
    );
  marks.push({ kind: 'gale', at: [at[0], at[1] - 0.03, at[2]], z: 0, speed: wind.speed, gust, tone });
}
/** With nothing open every launch carries its lift: a stem as high as you get, as warm as it is strong. */
function stems({ flat, marks }: Things, { world, axes: { z: back }, zoom }: Kit): void {
  for (const {
    spot,
    look: { facts }
  } of launchesInView()) {
    if (
      !facts ||
      !world.inside(...spot.at) ||
      (facts.climb ?? 0) < 0.35 ||
      (facts.storm ?? 0) >= 2 ||
      facts.top === null
    )
      continue;
    const a = world.at(...spot.at, spot.alt);
    const b = world.at(...spot.at, facts.top);
    const color = shades(liftTone(facts.climb!));
    band(flat, a, b, zoom * 0.0075, WHITE, 0.8, back, zoom * 0.011);
    band(flat, a, b, zoom * 0.0045, color, 1, back, zoom * 0.0085);
    marks.push({ kind: 'cap', at: b, z: facts.top, climb: facts.climb!, id: spot.id });
  }
}
/** Airspace as rooms with walls and a floor. */
function rooms({ flat }: Things, { world, axes: { z: back }, zoom }: Kit): void {
  if (!S.map.airspace) return;
  const [mx, my] = world.middle;
  const lines: Corners = [];
  for (const zone of valueOf(feed().airspace(world.box(FINE * 1.4))) ?? []) {
    const color = shades(zoneInk(zone));
    const low = Math.max(zone.low, 0);
    const high = Math.min(zone.high, HIGHEST);
    for (const line of bordersOf(zone)) {
      if (line.every(([x, y]) => Math.abs(x - mx) > FINE || Math.abs(y - my) > FINE)) continue;
      const thin = zoom * 0.0016;
      line.forEach((p, i) => {
        /* a post at every corner, walls between them in short pieces that follow the ground */
        band(lines, world.at(...p, Math.max(low, world.land(...p))), world.at(...p, high), thin, color, 0.8, back);
        const q = line[i + 1];
        const n = q ? Math.max(1, Math.round(Math.hypot(q[0] - p[0], q[1] - p[1]) / 14)) : 0;
        for (let k = 0; k < n; k++) {
          const [u, v] = [k / n, (k + 1) / n].map((share): Pos => [
            mix(p[0], q![0], share),
            mix(p[1], q![1], share)
          ]) as [Pos, Pos];
          const a = Math.max(low, world.land(...u));
          const b = Math.max(low, world.land(...v));
          quad(flat, world.at(...u, a), world.at(...v, b), world.at(...u, high), world.at(...v, high), color, 0.13);
          band(lines, world.at(...u, a), world.at(...v, b), thin, color, 0.8, back);
          band(lines, world.at(...u, high), world.at(...v, high), thin, color, 0.8, back);
        }
      });
    }
    /* a floor in the air has to be seen from below */
    if (low > 1000)
      for (const ring of zone.rings) {
        const m: Pos = [
          ring.reduce((sum, [x]) => sum + x, 0) / ring.length,
          ring.reduce((sum, [, y]) => sum + y, 0) / ring.length
        ];
        ring.forEach((p, i) => {
          const q = ring[(i + 1) % ring.length]!;
          for (const v of [world.at(...m, low), world.at(...p, low), world.at(...q, low)])
            flat.push(...v, ...color, 0.13);
        });
      }
  }
  for (const v of lines) flat.push(v);
}
/** A line in the air: position, height, and the ground under it. */
export type FlightPoint = readonly [x: number, y: number, z: number, ground: number];
/** With a curtain down to the ground, so its height can be seen. */
function flight({ flat }: Things, { world, axes: { z: back }, zoom }: Kit, path: readonly FlightPoint[]): void {
  const thick = zoom * 0.0045;
  const over: Corners = [];
  path.slice(1).forEach(([x2, y2, z2, g2], i) => {
    const [x, y, z, g] = path[i]!;
    const a = world.at(x, y, z);
    const b = world.at(x2, y2, z2);
    quad(flat, world.at(x, y, g), world.at(x2, y2, g2), a, b, PLAN, 0.2);
    band(over, a, b, thick * 1.9, WHITE, 0.95, back);
  });
  path.slice(1).forEach(([x2, y2, z2], i) => {
    const [x, y, z] = path[i]!;
    band(over, world.at(x, y, z), world.at(x2, y2, z2), thick, PLAN, 1, back);
  });
  for (const v of over) flat.push(v);
}
/** Rain: fine lines from the cloud to the ground, leaning with the wind. */
function rain({ flat }: Things, { world, axes: { z: back }, zoom }: Kit, weather: Weather): void {
  const wind = weather.hour && windOver(weather.hour, (weather.hour.ground ?? 0) + 800);
  const [east, north] = wind ? part(wind) : [0, 0];
  for (const { at, ground, top } of showers(world, weather)) {
    const lean = ((top - ground) / 1000) * 0.035 * 2 * KMH;
    band(
      flat,
      world.at(...at, ground),
      world.at(at[0] - east * lean, at[1] + north * lean, top),
      zoom * 0.0011,
      RAIN,
      0.34,
      back
    );
  }
}

/* ---- wind as streaks in the air, at the height chosen on the map ---- */
interface Mote {
  x: number;
  y: number;
  age: number;
}
const motes: Mote[] = [];
const COUNT = 260;
const LIFE = 2.6;
function streaks(things: Things, { world, axes: { z: back }, zoom, dt }: Kit): void {
  const read = S.map.wind ? windNow() : null;
  const [x0, y0] = world.box(FINE);
  const { height } = S.map;
  if (!read) return;
  while (motes.length < COUNT) motes.push({ x: Math.random(), y: Math.random(), age: Math.random() * (LIFE - 0.2) });
  for (const mote of motes) {
    mote.age += dt || 0.0001;
    if (mote.age > LIFE || mote.x < 0 || mote.y < 0 || mote.x > 1 || mote.y > 1) {
      mote.x = Math.random();
      mote.y = Math.random();
      mote.age = 0;
    }
    const x = x0 + mote.x * FINE;
    const y = y0 + mote.y * FINE;
    const wind = read(x, y);
    const ground = world.ground(x, y);
    if (!wind || ground === null) {
      mote.age = 9;
      continue;
    }
    const speed = Math.hypot(...wind);
    const v = speed * KMH;
    const top = height.kind === 'top' ? valueOf(weekOf(latLon([x, y])))?.at(Math.round(S.t))?.lift.top : null;
    const z =
      height.kind === 'launch'
        ? ground + 90
        : height.kind === 'top'
          ? (top ?? ground + 90)
          : 'metres' in height
            ? (height.kind === 'ground' ? ground : 0) + height.metres
            : ground + 90;
    const long = (0.35 + v * 0.034) * Math.min(1, mote.age * 1.4) * Math.min(1, (LIFE - mote.age) * 2) * world.units;
    const tx = x + (wind[0] / (speed || 1)) * long;
    const ty = y - (wind[1] / (speed || 1)) * long;
    band(
      things.flat,
      world.at(x, y, z),
      world.at(tx, ty, height.kind === 'launch' ? world.land(tx, ty) + 90 : z),
      0,
      WHITE,
      0.85,
      back,
      zoom * 0.0021
    );
    mote.x += wind[0] * KMH * dt * 0.0021;
    mote.y -= wind[1] * KMH * dt * 0.0021;
  }
  things.moves = dt > 0;
}

export function standing(
  kit: Kit,
  weather: Weather,
  t: number,
  path: readonly FlightPoint[] | null,
  yaw: number
): Things {
  const things: Things = { flat: [], free: [], marks: [], moves: false };
  const open = S.pane === 'launch' ? S.site : null;
  rain(things, kit, weather);
  rooms(things, kit);
  streaks(things, kit);
  if (path && path.length > 1) flight(things, kit, path);
  if (open && kit.standing) gale(things, kit, open, t, yaw);
  else if (open) mast(things, kit, open, t, weather);
  if (!S.pane || S.pane === 'layers' || S.pane === 'board') stems(things, kit);
  return things;
}
export const landingOf = (spot: Spot): Pos | null => valueOf(landingAt(spot))?.at ?? null;
