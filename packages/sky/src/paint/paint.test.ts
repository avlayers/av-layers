import { expect, it } from 'vitest';
import type { Feature } from '../day/index.ts';
import {
  paintColumn,
  paintDay,
  paintField,
  paintNow,
  paintWind,
  read,
  readDay,
  streamer,
  type Hour
} from '../index.ts';
import { EDGES, hill, hour as fairHour } from '../../test/make.ts';
import { EXAMPLES } from '../../test/skies.ts';

const strain = (_: number, speed: number): number => speed / 7;
const W = 380;
const H = 280;
const HOLE = /NaN|undefined|Infinity|null|\[object/;
/** Colours are set in the stylesheet only. */
const STYLING = /[\s"](fill|stroke|color|opacity|font-[a-z]+|stroke-[a-z]+)="(?!url)|#[0-9a-f]{6}|rgba?\(/i;
const PAIRED = /<(\/?)(g|defs|svg|text|clipPath|linearGradient|pattern)[ >]/g;
const sound = (svg: string, what: string) => {
  const hole = svg.search(HOLE);
  expect(hole, `${what}: ${svg.slice(Math.max(0, hole - 60), hole + 40)}`).toBeLessThan(0);
  expect(svg, what).not.toMatch(STYLING);
  const open = new Map<string, number>();
  for (const [, close, tag] of svg.matchAll(PAIRED)) open.set(tag, (open.get(tag) ?? 0) + (close ? -1 : 1));
  for (const [tag, count] of open) expect(count, `${what}: <${tag}> is not closed`).toBe(0);
};
const ids = (svg: string, what: string) => {
  const own = new Set([...svg.matchAll(/ id="([^"]+)"/g)].map(m => m[1]));
  for (const [, id] of svg.matchAll(/url\(#([^)]+)\)/g))
    expect(own.has(id), `${what}: nothing is called ${id}`).toBe(true);
};
const all: [string, readonly Hour[]][] = [
  ...EXAMPLES.map((e): [string, readonly Hour[]] => [e.id, e.hours]),
  ...Object.entries(EDGES).map(([id, e]): [string, readonly Hour[]] => [id, e[1]])
];

it('every day can be drawn at every size with valid numbers', () => {
  for (const [id, hours] of all) {
    const ground = hours[0]?.ground ?? 600;
    const day = readDay(hours);
    const place = hill(ground);
    for (const [detail, w, h] of [
      ['full', W, H],
      ['card', 200, 120],
      ['week', 50, 200]
    ] as const) {
      const frame = {
        id: 'x',
        x: (t: number) => ((t - 5.5) / 15) * w,
        y: (z: number) => h - 10 - ((z - ground) / 3400) * (h - 18),
        from: 5.5,
        to: 20.5,
        lo: ground,
        hi: ground + 3400,
        floor: h - 10,
        detail,
        strain,
        valley: hours.map((_, i) => (i % 5 === 4 ? null : i))
      };
      const svg = paintDay(day, place, frame);
      sound(svg, `${id} ${detail}`);
      ids(svg, id);
      if (detail === 'full')
        sound(
          paintWind(day, place, frame, {
            hours: [7, 13, 19],
            heights: [ground + 200, ground + 2500],
            style: 'barb'
          }),
          id
        );
    }
  }
});
it('a cumulus that can pull a glider in has arrows below it, at its hour', () => {
  const pulled = (hours: readonly number[]) => {
    const day = readDay([12, 13, 14, 15].map(at => fairHour(at)));
    const [cloud] = day.features.filter(({ kind }) => kind === 'cumulus') as readonly Feature<'cumulus'>[];
    const layers = cloud!.layers.map((layer, i) => ({ ...layer, cloudSuck: hours.includes(cloud!.hours[i]!) }));
    const frame = {
      id: 'x',
      x: (t: number) => t * 100,
      y: (z: number) => H - z / 20,
      from: 11.5,
      to: 15.5,
      lo: 600,
      hi: 5000,
      floor: H,
      detail: 'full' as const,
      strain
    };
    const svg = paintDay({ ...day, features: [{ ...cloud!, layers }] }, hill(600), frame);
    return Number(/class="updraft"[^>]* d="M([\d.]+)/.exec(svg)?.[1] ?? 0);
  };
  expect(pulled([])).toBe(0);
  expect(pulled([14, 15])).toBeGreaterThan(1450);
  expect(pulled([12])).toBeLessThan(1250);
});
it('every hour can be drawn as a picture, a field and a sounding', () => {
  for (const [id, hours] of all)
    for (const h of hours) {
      const air = read(h);
      const place = hill(h.ground);
      const now = {
        id: 'n',
        w: W,
        h: 132,
        strain,
        height: (z: number) => String(Math.round(z)),
        speed: (v: number) => String(Math.round(v * 3.6)),
        climb: String,
        marks: {}
      };
      const what = `${id} at ${h.hour}`;
      for (const svg of [
        paintNow(air, place, now),
        paintNow(air, place, { ...now, h: 300 }),
        paintField(air, hill(h.ground, { kind: 'field', landing: null, faces: null }), now)
      ]) {
        sound(svg, what);
        ids(svg, what);
      }
      const y = (z: number) => 270 - ((z - h.ground) / 3400) * 262;
      const c = paintColumn(air, h.ground + 720, {
        id: 'c',
        x0: 44,
        x1: 330,
        y,
        lo: h.ground,
        hi: h.ground + 3400,
        degrees: t => String(t)
      });
      sound(c.art, what);
      ids(c.art, what);
      if (c.thermal === null) continue;
      expect(c.thermal).toBeGreaterThanOrEqual(44);
      expect(c.thermal).toBeLessThanOrEqual(330);
    }
});
it('the wind over a field is against the tow, with its gusts', () => {
  for (const from of [0, 90, 180, 270]) {
    const launchWind = { speed: 6, from, gust: 9 };
    const frame = {
      id: 'n',
      w: W,
      h: 132,
      strain,
      height: String,
      speed: String,
      climb: String,
      marks: {},
      launchWind
    };
    const svg = paintField(read(fairHour(13)), hill(600, { kind: 'field', faces: null }), frame);
    const [, smoke] = /class="smoke" d="M[^c]*c(-?[\d.]+)/.exec(svg)!;
    const [sock] = /<g[^>]*><path class="sock"/.exec(svg)!;
    expect([Number(smoke) < 0, sock.includes('scale(-1')]).toEqual([true, true]);
    expect(svg).toMatch(/>6<tspan[^>]*>9</);
  }
});
it('rain has the right width on a day with one forecast for its first two hours', () => {
  const frame = { x: (t: number) => t * 20, y: (z: number) => 270 - z / 20, from: 5, to: 21, lo: 600, hi: 4000 };
  const paint = (hours: readonly Hour[]) =>
    paintDay(readDay(hours), hill(600), { ...frame, id: 'x', floor: 270, detail: 'full', strain }).length;
  const wetAt = (hours: readonly Hour[], wet: number) =>
    hours.map(hour => (hour.hour === wet ? { ...hour, rain: 4 } : hour));
  const [, day] = EDGES['far-ahead'];
  const rain = (hours: readonly Hour[]) => paint(wetAt(hours, 15)) - paint(hours);
  expect(rain(day)).toBeGreaterThan(0);
  expect(rain([day[0], ...day])).toBe(rain(day));
});
it('missing sky is hatched', () => {
  const day = readDay(EDGES['levels-from-noon'][1]);
  const svg = paintDay(day, hill(600), {
    id: 'x',
    x: t => t * 20,
    y: z => 300 - z / 20,
    from: 5.5,
    to: 20.5,
    lo: 600,
    hi: 4000,
    floor: 280,
    detail: 'full',
    strain
  });
  expect(svg).toMatch(/url\(#xh\)/);
});
it('measured wind can be calm, without gusts and without a direction', () => {
  for (const r of [
    { speed: 0, gust: 0, from: null },
    { speed: 4, gust: null, from: 200 },
    { speed: 22, gust: 31, from: 359 }
  ])
    for (const f of ['live', 'aging', 'stale'] as const) sound(streamer(0, 0, r, f), JSON.stringify(r));
});
