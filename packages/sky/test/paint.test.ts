import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  liftTone,
  paintColumn,
  paintDay,
  paintField,
  paintNow,
  paintWind,
  read,
  readDay,
  streamer,
  type Hour
} from '../src/index.ts';
import { EDGES, hill } from './make.ts';
import { EXAMPLES } from './skies.ts';

const limits = { wind: 7, gust: 11, land: 6 };
const W = 380;
const H = 280;
const HOLE = /NaN|undefined|Infinity|null|\[object/;
const PAIRED = /<(\/?)(g|defs|svg|text|clipPath|linearGradient|pattern)[ >]/g;
const sound = (svg: string, what: string) => {
  const hole = svg.search(HOLE);
  assert.ok(hole < 0, `${what}: ${svg.slice(Math.max(0, hole - 60), hole + 40)}`);
  const open = new Map<string, number>();
  for (const [, close, tag] of svg.matchAll(PAIRED)) open.set(tag, (open.get(tag) ?? 0) + (close ? -1 : 1));
  for (const [tag, count] of open) assert.equal(count, 0, `${what}: <${tag}> is not closed`);
};
const ids = (svg: string, what: string) => {
  const own = new Set([...svg.matchAll(/ id="([^"]+)"/g)].map(m => m[1]));
  for (const [, id] of svg.matchAll(/url\(#([^)]+)\)/g)) assert.ok(own.has(id), `${what}: nothing is called ${id}`);
};
const all: [string, readonly Hour[]][] = [
  ...EXAMPLES.map((e): [string, readonly Hour[]] => [e.id, e.hours]),
  ...Object.entries(EDGES).map(([id, e]): [string, readonly Hour[]] => [id, e[1]])
];

test('every day can be painted at every size, without a hole in the numbers', () => {
  for (const [id, hours] of all) {
    const ground = hours[0]?.ground ?? 600;
    const day = readDay(hours);
    const place = hill(ground);
    for (const [detail, w, h] of [
      [2, W, H],
      [1, 200, 120],
      [0, 50, 200]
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
        limits,
        valley: hours.map((_, i) => (i % 5 === 4 ? null : i))
      };
      const svg = paintDay(day, place, frame);
      sound(svg, `${id} ${detail}`);
      ids(svg, id);
      if (detail === 2)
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
test('every hour can be painted as a place, a field and a sounding', () => {
  for (const [id, hours] of all)
    for (const h of hours) {
      const air = read(h);
      const place = hill(h.ground);
      const now = {
        id: 'n',
        w: W,
        h: 132,
        limits,
        height: (z: number) => String(Math.round(z)),
        speed: (v: number) => String(Math.round(v * 3.6)),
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
      if (c.bubble !== null) assert.ok(c.bubble >= 44 && c.bubble <= 330);
    }
});
test('rain has its width on a day whose first two hours are one forecast', () => {
  const frame = { x: (t: number) => t * 20, y: (z: number) => 270 - z / 20, from: 5, to: 21, lo: 600, hi: 4000 };
  const paint = (hours: readonly Hour[]) =>
    paintDay(readDay(hours), hill(600), { ...frame, id: 'x', floor: 270, detail: 2, limits }).length;
  const wetAt = (hours: readonly Hour[], wet: number) =>
    hours.map(hour => (hour.hour === wet ? { ...hour, rain: 4 } : hour));
  const [, day] = EDGES['far-ahead'];
  const rain = (hours: readonly Hour[]) => paint(wetAt(hours, 15)) - paint(hours);
  assert.ok(rain(day) > 0);
  assert.equal(rain([day[0], ...day]), rain(day));
});
test('a missing sky is hatched and never looks clear', () => {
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
    detail: 2,
    limits
  });
  assert.match(svg, /url\(#xh\)/);
});
test('the lift scale gets darker all the way, so it works without colour vision', () => {
  const light = (v: number) => {
    const [r, g, b] = liftTone(v).match(/\d+/g)!.map(Number);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  for (let v = 0.4; v < 7; v += 0.2) assert.ok(light(v) >= light(v + 0.2) - 0.5, `at ${v}`);
});
test('a live mark survives calm, missing gust and missing direction', () => {
  for (const r of [
    { speed: 0, gust: 0, from: null },
    { speed: 4, gust: null, from: 200 },
    { speed: 22, gust: 31, from: 359 }
  ])
    for (const f of ['live', 'aging', 'stale'] as const) sound(streamer(0, 0, r, f), JSON.stringify(r));
});
