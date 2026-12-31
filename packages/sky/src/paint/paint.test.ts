import { scales } from '@av/tokens';
import { DRY_LAPSE_K_PER_KM } from '@av/thermodynamics/constants';
import { describe, expect, it } from 'vitest';
import { airWith, EDGES, hill, hour as fairHour, levelsAt } from '../../../air/test/make.ts';
import { EXAMPLES } from '../../../air/test/skies.ts';
import { airAt, groundAir, read, readDay, RULES, type Feature, type Hour } from '@av/air';
import { paintColumn, paintDay, paintField, paintNow, paintWind } from '../index.ts';
import type { Frame } from './day/index.ts';
import { paintLift } from './lift.ts';

const strain = (speed: number): number => speed / 7;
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
  gust: (v: number) => String(Math.ceil(v * 3.6)),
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
            heights: [ground + 200, ground + 2500],
            half: 2.5
          }),
          id
        );
    }
  }
});
it('lift has a climb rate only down to the foot of the mixed air, and the lowest colour from there to the ground', () => {
  const columns = [0, 100].map(x => ({ x, mixed: { foot: 1500, depth: 900, velocity: 2 } }));
  const y = (z: number): number => (2400 - z) / 10;
  const svg = paintLift(columns, 'M0 40L100 40', { id: 'l', lo: 600, hi: 2400, rows: 10, y });
  expect(svg).toMatch(/<clipPath id="l"><path d="M0 40L100 40L100 90L0 90Z"/);
  expect(svg).toMatch(/class="climb-band" data-lift="1" d="M0 40L100 40V180H0Z"/);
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
          isotherms: [-20, -10, 10, 20].map(level => ({ level, text: `${level}°` }))
        }
      );
      sound(c.art, what);
      ids(c.art, what);
      if (c.thermal === null) continue;
      expect(c.thermal).toBeGreaterThanOrEqual(44);
      expect(c.thermal).toBeLessThanOrEqual(330);
    }
});
it('keeps a trigger just above the minimum warming at the dry-lapse rounding boundary', () => {
  const levels = levelsAt([250, -2.3, -8], [500, -4.6, -10]);
  const air = read(fairHour(8, { ground: 0, temp: 0, dew: -5, levels, lift: NO_LIFT }));
  const frame = { id: 'c', x0: 0, x1: 300, y: (z: number) => 300 - z / 20, lo: 0, hi: 500, isotherms: [] };
  expect(paintColumn(air, hill(0, { launch: 250 }), frame).trigger).not.toBeNull();
});
it('the trigger temperature is that of launch, whatever ground the model has, and above the temperature there', () => {
  const VALLEY = 600;
  const morning = (ground: number): Hour => {
    const air = fairHour(8, { ground: VALLEY, temp: 12 });
    const at = airAt(air, ground)!;
    return { ...air, ground, temp: at.temp, dew: at.dew, levels: air.levels.filter(({ z }) => z > ground) };
  };
  const LAUNCH = 1500;
  const trigger = (ground: number, launch = LAUNCH, cooler = 0): number => {
    const hour = morning(ground);
    const frame = { id: 'c', x0: 0, x1: 300, y: (z: number) => 300 - z / 20, lo: VALLEY, hi: 4000, isotherms: [] };
    const air = { ...hour, temp: hour.temp! - cooler, lift: NO_LIFT };
    return paintColumn(read(air), hill(VALLEY, { launch }), frame).trigger?.temp ?? NaN;
  };
  expect(trigger(VALLEY)).toBeGreaterThan(groundAir(morning(VALLEY), LAUNCH).temp!);
  expect(trigger(1000)).toBeCloseTo(trigger(VALLEY), 0);
  /* below the ground of the model it is on the same dry adiabat as at that ground */
  expect(trigger(1000, 800, 2) - trigger(1000, 1000, 2)).toBeCloseTo((DRY_LAPSE_K_PER_KM * 200) / 1000, 6);
  /* none more than 1,000 m below the model's ground, where the air at launch is unknown */
  expect([701, 699].map(launch => Number.isNaN(trigger(1700, launch, 2)))).toEqual([false, true]);
  /* in a cold pool the air at launch is no warmer than at the model's ground, and the rising air still dry */
  const pool = morning(1000);
  const cold = { ...pool, temp: airAt(pool, 1300)!.temp - 3 };
  expect(groundAir(cold, 800).temp).toBeCloseTo(cold.temp, 6);
  const gap = (launch: number) => trigger(1000, launch, pool.temp! - cold.temp);
  expect(gap(800) - gap(1000)).toBeCloseTo((DRY_LAPSE_K_PER_KM * 200) / 1000, 6);
  expect(gap(800)).toBeGreaterThan(groundAir(cold, 800).temp!);
});
it('a dew point outside of the sounding is not drawn along its edge', () => {
  const [ground, edge] = [600, 44];
  /* below 2000 m much drier than above */
  const levels = levelsAt([ground, 14, -30], [2000, 4, -30], [2100, 4, 0], [3000, -4, -8], [4000, -12, -16]);
  const frame = { id: 'c', x0: edge, x1: 300, y: (z: number) => 300 - z / 20, lo: ground, hi: 4000, isotherms: [] };
  const { art } = paintColumn(read(fairHour(12, { ground, levels, temp: 14, dew: -30 })), hill(ground), frame);
  const [, d = ''] = /class="curve dew" d="([^"]*)"/.exec(art)!;
  const points = d
    .split(/[ML]/)
    .filter(Boolean)
    .map(point => point.trim().split(' ').map(Number));
  expect(points.length).toBeGreaterThan(5);
  expect(points.filter(([x = 0]) => x <= edge)).toEqual([]);
});
it('the wind over a field is against the tow, with its gusts', () => {
  for (const from of [0, 90, 180, 270]) {
    const launchWind = { speed: 6, from, gust: 9 };
    const svg = paintField(read(fairHour(13)), FIELD, { ...NOW, speed: String, gust: v => `G${v}`, launchWind });
    const [, smoke] = /class="smoke" d="M[^c]*c(-?[\d.]+)/.exec(svg)!;
    const [sock] = /<g[^>]*><path class="sock"/.exec(svg)!;
    expect([Number(smoke) < 0, sock.includes('scale(-1')]).toEqual([true, true]);
    expect(svg).toMatch(/>6<tspan[^>]*>G9</);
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
it('missing sky is hatched, and missing rain at the bottom alone, so it does not read as dry', () => {
  expect(paintDay(readDay(EDGES['levels-from-noon'][1]), hill(600), DAY)).toMatch(/url\(#xh\)/);
  const hatches = (rain: number | null) => {
    const day = readDay([12, 13, 14].map(at => fairHour(at, { rain: at === 13 ? rain : 0 })));
    const svg = paintDay(day, hill(600), DAY);
    return [...svg.matchAll(/<rect fill="url\(#xh\)"[^>]* y="([\d.]+)"[^>]* height="([\d.]+)"/g)].map(
      m => +m[1]! + +m[2]!
    );
  };
  expect([hatches(0), hatches(null)]).toEqual([[], [DAY.floor]]);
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
  it('has a bolt at each hour of a storm, hollow where it is dry', () => {
    const levels = { 12: 2, 13: 2, 14: 3, 15: 1 } as Readonly<Record<number, 1 | 2 | 3>>;
    const stormy = readDay(Array.from({ length: 12 }, (_, i) => fairHour(8 + i, { storm: levels[8 + i] ?? 0 })));
    const bolts = [
      ...paintDay(stormy, hill(600), DAY).matchAll(/translate\(([\d.]+)[^>]*><path class="bolt"( data-hollow)?/g)
    ];
    expect(bolts.map(([, x, isHollow]) => [Math.round(Number(x)), !!isHollow])).toEqual(
      [12, 13, 14, 15].map(hour => [Math.round(DAY.x(hour)), hour === 15])
    );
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
  it('aligns the daylight gradient with actual timestamps across DST transitions and guards single/repeated hours', () => {
    const place = hill(600, { lat: 47.37, lon: 8.54 });
    const grad = (svg: string) => /<linearGradient id="xa"[^>]*>([\s\S]*?)<\/linearGradient>/.exec(svg)![1]!;
    // Spring forward (Europe/Zurich 2026-03-29: UTC+1 at 00:00, UTC+2 from 03:00 on).
    const springHours = [
      fairHour(0, { at: Date.UTC(2026, 2, 28, 23), validAt: Date.UTC(2026, 2, 28, 23) }),
      fairHour(1, { at: Date.UTC(2026, 2, 29, 0), validAt: Date.UTC(2026, 2, 29, 0) }),
      ...Array.from({ length: 18 }, (_, i) => {
        const h = 3 + i;
        const at = Date.UTC(2026, 2, 29, h - 2);
        return fairHour(h, { at, validAt: at });
      })
    ];
    const springDaytimeOnly = springHours.slice(2);
    const springSvg = paintDay(readDay(springHours), place, DAY);
    const springRefSvg = paintDay(readDay(springDaytimeOnly), place, DAY);
    sound(springSvg, 'spring DST');
    expect(grad(springSvg)).toBe(grad(springRefSvg));

    // Fall back (Europe/Zurich 2026-10-25: UTC+2 through first 02:00, UTC+1 from second 02:00 on).
    const fallHours = [
      fairHour(0, { at: Date.UTC(2026, 9, 24, 22), validAt: Date.UTC(2026, 9, 24, 22) }),
      fairHour(1, { at: Date.UTC(2026, 9, 24, 23), validAt: Date.UTC(2026, 9, 24, 23) }),
      fairHour(2, { at: Date.UTC(2026, 9, 25, 0), validAt: Date.UTC(2026, 9, 25, 0) }),
      fairHour(2, { at: Date.UTC(2026, 9, 25, 1), validAt: Date.UTC(2026, 9, 25, 1) }),
      ...Array.from({ length: 18 }, (_, i) => {
        const h = 3 + i;
        const at = Date.UTC(2026, 9, 25, h - 1);
        return fairHour(h, { at, validAt: at });
      })
    ];
    const fallDaytimeOnly = fallHours.slice(4);
    const fallSvg = paintDay(readDay(fallHours), place, DAY);
    const fallRefSvg = paintDay(readDay(fallDaytimeOnly), place, DAY);
    sound(fallSvg, 'fall DST');
    expect(grad(fallSvg)).toBe(grad(fallRefSvg));

    // Single-hour day and repeated-hour-only day never divide by zero.
    const singleSvg = paintDay(readDay([fairHour(12)]), place, DAY);
    sound(singleSvg, 'single hour');
    const repeatedOnlySvg = paintDay(
      readDay([
        fairHour(2, { at: Date.UTC(2026, 9, 25, 0), validAt: Date.UTC(2026, 9, 25, 0) }),
        fairHour(2, { at: Date.UTC(2026, 9, 25, 1), validAt: Date.UTC(2026, 9, 25, 1) })
      ]),
      place,
      { ...DAY, from: 1.5, to: 2.5 }
    );
    sound(repeatedOnlySvg, 'repeated hour only');
  });
});
it('the first colour of lift starts where a glider climbs', () => {
  expect(scales.climb.steps[0]).toBe(RULES.climbMin);
});
