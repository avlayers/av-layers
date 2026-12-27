import { describe, expect, it } from 'vitest';
import { airWith, EDGES, hill, hour as fairHour, levelsAt } from '../../test/make.ts';
import { EXAMPLES } from '../../test/skies.ts';
import type { Feature } from '../day/index.ts';
import { airAt, paintColumn, paintDay, paintField, paintNow, paintWind, read, readDay, type Hour } from '../index.ts';
import { RULES } from '../rules.ts';
import type { Frame } from './day/index.ts';
import { paintLift } from './lift.ts';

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
const NO_LIFT = { top: null, climb: 0, base: null, cloudTop: null, clouds: 'none' } as const;
const CLOSED = { all: 1, low: 1, mid: 0, high: 0 };
const OVERCAST = airWith([[1500, 2100]]);
/** The frame of a picture of an hour. */
const NOW = {
  ...{ id: 'n', w: W, h: 132, strain, marks: {} },
  height: (z: number) => String(Math.round(z)),
  speed: (v: number) => String(Math.round(v * 3.6)),
  climb: String
};
const FIELD = hill(600, { kind: 'field', launch: 600, faces: null });
const DAY: Frame = {
  ...{ id: 'x', x: (t: number) => t * 20, y: (z: number) => 300 - z / 20, from: 5.5, to: 20.5 },
  ...{ lo: 600, hi: 4000, floor: 280, detail: 'full', strain }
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
      ['days', 110, 200]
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
        isotherms: [-5, 0, 5].map(level => ({ level, text: `${level}°` }))
      };
      const svg = paintDay(day, place, frame);
      sound(svg, `${id} ${detail}`);
      ids(svg, id);
      if (detail === 'full')
        sound(
          paintWind(day, place, frame, {
            hours: [7, 13, 19],
            heights: [ground + 200, ground + 2500]
          }),
          id
        );
    }
  }
});
it('lift has a climb rate only down to the foot of the mixed air, and is pale below it', () => {
  const columns = [0, 100].map(x => ({ x, mixed: { foot: 1500, depth: 900, velocity: 2 } }));
  const y = (z: number): number => (2400 - z) / 10;
  const svg = paintLift(columns, 'M0 40L100 40', { id: 'l', lo: 600, hi: 2400, rows: 10, y });
  expect(svg).toMatch(/class="climb-band"[^>]* d="M0 40L100 40L100 90L0 90Z"/);
  expect(svg).toMatch(/class="climb-foot"[^>]* d="M0 40L100 40V180H0Z"/);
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
      const what = `${id} at ${h.hour}`;
      for (const svg of [
        paintNow(air, place, NOW),
        paintNow(air, place, { ...NOW, h: 300 }),
        paintField(air, { ...FIELD, launch: h.ground }, NOW)
      ]) {
        sound(svg, what);
        ids(svg, what);
      }
      const y = (z: number) => 270 - ((z - h.ground) / 3400) * 262;
      const c = paintColumn(
        air,
        { ...place, launch: h.ground + 720 },
        {
          id: 'c',
          x0: 44,
          x1: 330,
          y,
          lo: h.ground,
          hi: h.ground + 3400,
          degrees: t => String(t)
        }
      );
      sound(c.art, what);
      ids(c.art, what);
      if (c.thermal === null) continue;
      expect(c.thermal).toBeGreaterThanOrEqual(44);
      expect(c.thermal).toBeLessThanOrEqual(330);
    }
});
it('the trigger temperature is that of the valley, whatever ground the model has', () => {
  const VALLEY = 600;
  const morning = (ground: number): Hour => {
    const air = fairHour(8, { ground: VALLEY, temp: 12 });
    const at = airAt(air, ground)!;
    return { ...air, ground, temp: at.temp, dew: at.dew, levels: air.levels.filter(({ z }) => z > ground) };
  };
  const trigger = (ground: number): number => {
    const frame = { id: 'c', x0: 0, x1: 300, y: (z: number) => 300 - z / 20, lo: VALLEY, hi: 4000, degrees: String };
    return paintColumn(read({ ...morning(ground), lift: NO_LIFT }), hill(VALLEY, { launch: 1500 }), frame).trigger!
      .temp;
  };
  expect(trigger(VALLEY)).toBeGreaterThan(12);
  expect(trigger(1000)).toBeCloseTo(trigger(VALLEY), 0);
});
it('the wind over a field is against the tow, with its gusts', () => {
  for (const from of [0, 90, 180, 270]) {
    const launchWind = { speed: 6, from, gust: 9 };
    const svg = paintField(read(fairHour(13)), FIELD, { ...NOW, speed: String, launchWind });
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
it('cold air is blue down to the ground until its inversion lifts off', () => {
  /* the foot of the warm air: on the ground until 8, 400 m above it from 9 on */
  const morning = (h: number): Hour => {
    const foot = h < 9 ? 610 : 1000;
    const knots = [
      [600, foot === 610 ? -2 : 4],
      [foot, foot === 610 ? -2 : 1],
      [foot + 300, 5],
      [4000, -15]
    ] as const;
    return fairHour(h, {
      levels: levelsAt(...knots.map(([z, temp]) => [z, temp, temp - 8] as const)),
      temp: knots[0][1]
    });
  };
  const day = readDay([6, 7, 8, 9, 10, 11].map(morning));
  const found = day.features.filter((one): one is Feature<'inversion'> => one.kind === 'inversion');
  expect(found.map(({ hours, layers }) => [hours, layers.map(({ onGround }) => onGround)])).toEqual([
    [
      [6, 7, 8],
      [true, true, true]
    ],
    [
      [9, 10, 11],
      [false, false, false]
    ]
  ]);
  const svg = paintDay(day, hill(600), DAY);
  expect([...svg.matchAll(/class="held-air"[^>]*data-ground/g)].length / 2).toBe(1);
});
describe('hours of one feature', () => {
  const SHEET = {
    ...{ id: 's', x: (t: number) => t * 20, y: (z: number) => 270 - z / 20, from: 5.5, to: 20.5 },
    ...{ lo: 600, hi: 4400, floor: 260, detail: 'full' as const, strain }
  };
  const paint = (hours: readonly Hour[]): string => paintDay(readDay(hours), hill(600), SHEET);
  it('have rain of their own strength', () => {
    const rates = [0.3, 0.3, 6, 6, 0.3];
    const wet = rates.map((rain, i) => fairHour(10 + i, { rain, lift: NO_LIFT, cover: CLOSED, levels: OVERCAST }));
    const strengths = [...paint(wet).matchAll(/<path class="rain"([^>]*?) d="([^"]+)"/g)].map(([, look, d]) => {
      const xs = [...d!.matchAll(/M([\d.]+)/g)].map(([, x]) => Number(x) / 20);
      return [look!.includes('data-hard'), Math.round(xs.reduce((sum, x) => sum + x, 0) / xs.length)];
    });
    expect(strengths).toEqual([
      [false, 10],
      [true, 12],
      [false, 14]
    ]);
  });
  it('have a closed layer or a broken one', () => {
    const covers = [0.5, 0.5, 1, 1];
    const hours = covers.map((low, i) =>
      fairHour(10 + i, { lift: NO_LIFT, cover: { all: low, low, mid: 0, high: 0 }, levels: OVERCAST })
    );
    const art = paint(hours);
    expect([art.includes('class="cloud"'), art.includes('class="cloud-layer"')]).toEqual([true, true]);
  });
  it('have the base of their own hour, also if it is above the top of the first', () => {
    const heights = [1000, 1300, 1600, 1900, 2200, 2500];
    const hours = heights.map((lo, i) =>
      fairHour(10 + i, { lift: NO_LIFT, cover: CLOSED, levels: airWith([[lo, lo + 250]]) })
    );
    const [feature] = readDay(hours).features.filter(({ kind }) => kind === 'deck');
    expect(feature!.hours).toHaveLength(heights.length);
    const [, d] = /class="cloud-layer"[^>]* d="([^"]+)"/.exec(paint(hours))!;
    const ys = [...d!.matchAll(/[\d.]+ ([\d.]+)/g)].map(([, y]) => Number(y));
    expect(Math.min(...ys)).toBeLessThan(SHEET.y(2500) + 1);
    /* the lower edge ends at the base of the last hour */
    expect(ys.some(y => Math.abs(y - SHEET.y(feature!.lo.at(-1)!)) < 1)).toBe(true);
  });
});
describe('a wave', () => {
  /** Rising air from 3,000 to 4,500 m, and a layer in it. */
  const inWave = (cover: number): Hour => {
    const levels = airWith([[3300, 3800]]).map(level => ({
      ...level,
      u: 14,
      up: level.z >= 3000 && level.z <= 4500 ? 1.2 : 0
    }));
    return fairHour(12, { lift: NO_LIFT, cover: { all: cover, low: 0, mid: cover, high: 0 }, levels });
  };
  it('makes a lens of thin broken cloud, but a closed layer stays one', () => {
    const [broken, closed] = [0.5, 1].map(cover => read(inWave(cover)));
    expect([broken!.wave.length, closed!.wave.length]).toEqual([1, 1]);
    expect([broken!.decks[0]!.isLens, closed!.decks[0]!.isLens]).toEqual([true, undefined]);
    const [lens, layer] = [broken!, closed!].map(air => paintNow(air, hill(600), { ...NOW, h: 300 }));
    expect([lens!.includes('class="lens"'), lens!.includes('class="cloud-layer"')]).toEqual([true, false]);
    expect([layer!.includes('class="lens"'), layer!.includes('class="cloud-layer"')]).toEqual([false, true]);
  });
});
it('missing sky is hatched', () => {
  const day = readDay(EDGES['levels-from-noon'][1]);
  expect(paintDay(day, hill(600), DAY)).toMatch(/url\(#xh\)/);
});
describe('an hour', () => {
  const pictures = (more: Partial<Hour>) => {
    const air = read(fairHour(13, more));
    return [paintNow(air, hill(600), NOW), paintField(air, FIELD, NOW)] as const;
  };
  const NO_CLOUD = { top: 2100, climb: 1.8, base: null, cloudTop: null, clouds: 'none' } as const;
  it.each<[string, Partial<Hour>, RegExp]>([
    ['cloud without a known height', { cover: { all: 0.65, low: 0.65, mid: 0, high: 0 }, lift: NO_CLOUD }, />\?</],
    ['no data about cloud', { cover: { all: null, low: null, mid: null, high: null } }, /url\(#nm\)/],
    ['dry lightning', { storm: 1 }, /class="bolt" data-hollow/],
    ['haze', { sight: 2000 }, /class="haze-over"/]
  ])('has a sign for %s at a slope and at a tow field', (_name, more, sign) => {
    for (const svg of pictures(more)) expect(svg).toMatch(sign);
  });
  it('has its numbers above the haze', () => {
    for (const svg of pictures({ sight: 2000 })) expect(svg.indexOf('haze-over')).toBeLessThan(svg.indexOf('"number'));
  });
  it('has the number of a low layer inside of the picture', () => {
    const levels = airWith([[1100, 1500]]);
    const [, svg] = pictures({ levels, cover: { all: 1, low: 1, mid: 0, high: 0 }, lift: NO_CLOUD });
    const [, y] = /class="number"[^>]*data-on="cloud"[^>]* y="([\d.]+)"/.exec(svg)!;
    expect(Number(y)).toBeGreaterThanOrEqual(16);
  });
});
describe('a day', () => {
  const dayOf = (more: (hour: number) => Partial<Hour>) =>
    paintDay(readDay(Array.from({ length: 13 }, (_, i) => fairHour(7 + i, more(7 + i)))), hill(600), DAY);
  it('has the hill as high as the number of the lift, also for a weak climb', () => {
    const top = (climb: number): number => {
      const [, d] = /class="lift-edge"[^>]* d="([^"]+)"/.exec(
        dayOf(h => ({ lift: { ...fairHour(h).lift, climb: h >= 11 && h <= 15 ? climb : 0 } }))
      )!;
      return Math.min(...[...d.matchAll(/[\d.]+ ([\d.]+)/g)].map(([, y]) => Number(y)));
    };
    expect(top(RULES.climbMin)).toBe(top(3));
  });
  it('has the outflow of a storm in front of the storm', () => {
    const storm = { storm: 3, rain: 8, cape: 1500 } as const;
    const after = { u: -9, v: 0, gust: 19, temp: 14 };
    const svg = dayOf(h => {
      if (h < 15) return {};
      return h === 15 ? storm : after;
    });
    expect(svg).toContain('data-arrival');
    expect(svg.indexOf('data-arrival')).toBeGreaterThan(svg.indexOf('storm'));
  });
});
