/** The picture of an hour shows every cloud that the call reports, and its numbers fit in. */
import { describe, expect, it } from 'vitest';
import { drawnScale, type DrawnSize } from '@av/tokens';
import { hill, hour } from '../../../test/make.ts';
import { paintNow, read, type Hour, type NowFrame } from '../../index.ts';

const place = hill(600);
const NONE = { all: 0, low: 0, mid: 0, high: 0 };
const NO_LIFT = { top: null, climb: null, base: null, cloudTop: null, clouds: null } as const;
/** A dry profile, so only `more` adds cloud. */
const dry = (more: Partial<Hour> = {}): Hour => ({
  ...hour(13),
  levels: [600, 1500, 3000, 6000, 9000].map((z, i) => ({ z, temp: 20 - 7 * i, dew: -15 - 9 * i, u: 1, v: 1, up: 0 })),
  cover: NONE,
  lift: NO_LIFT,
  sight: 60_000,
  rain: 0,
  storm: 0,
  ...more
});
const W = 390;
const frame: NowFrame = {
  id: 'p',
  w: W,
  h: 250,
  strain: () => 0,
  height: metres => String(Math.round(metres)),
  speed: v => String(Math.round(v * 3.6)),
  climb: v => v.toFixed(1),
  marks: {}
};
const draw = (air: Hour, more: Partial<NowFrame> = {}, own = place): string =>
  paintNow(read(air), own, { ...frame, ...more });

it('has no clouds in a clear sky', () => {
  expect(draw(dry())).not.toMatch(/class="(cloud|cloud-layer|fog-bank|hatch)"/);
});
it('shows a launch in cloud if the cumulus base is below it', () => {
  const base = place.launch - 300;
  const lift = { top: base, climb: 1.5, base, cloudTop: place.launch + 600, clouds: 'cumulus' } as const;
  const svg = draw(dry({ lift, cover: { ...NONE, all: 0.4, low: 0.4 } }));
  expect(svg).toContain('class="cloud-layer"');
  expect(svg).toMatch(/class="pole" data-hidden/);
});
it('covers the sky if the forecast has low cloud without a height', () => {
  const svg = draw(dry({ cover: { ...NONE, all: 1, low: 1 } }));
  expect(svg).toContain('class="cloud-layer"');
  expect(svg).toContain('data-grey');
  expect(svg).toContain('>?<');
});
it('hatches the upper edge if the forecast has no cloud cover', () => {
  expect(draw(dry({ cover: { all: null, low: null, mid: null, high: null } }))).toContain('class="hatch"');
});
it('keeps fog at the landing below a closed layer', () => {
  const levels = dry().levels.map(level => (level.z === 1500 ? { ...level, dew: level.temp } : level));
  const svg = draw(dry({ levels, sight: 200, cover: { ...NONE, all: 1, low: 1 } }));
  expect(svg).toContain('class="fog-bank"');
});
/** The left and the right end of every text, from its size and an average width of a letter. */
const spans = (svg: string): readonly (readonly [words: string, left: number, right: number])[] =>
  [...svg.matchAll(/<text([^>]*) x="([-\d.]+)"[^>]*>([^<]*)</g)].map(([, tag, at, words]) => {
    const [, size] = /data-size="([^"]+)"/.exec(tag)!;
    const wide = words.length * drawnScale[size as DrawnSize] * 0.56;
    const left = Number(at) - (tag.includes('data-anchor="middle"') ? wide / 2 : 0);
    return [words, left, left + wide];
  });
const FEET = (metres: number): string => (Math.round((metres * 3.28084) / 50) * 50).toLocaleString('en-US');
it.each([8, 11, 13, 16])('has all numbers inside of the picture at %i:00, in metres and in feet', at => {
  const all = [frame.height, FEET].flatMap(height => spans(draw(hour(at), { h: 132, height })));
  expect(all.length).toBeGreaterThan(2);
  expect(all.filter(([, left, right]) => left < -1 || right > W + 1)).toEqual([]);
});

it('has a layer below its lower edge only if that decided the check', () => {
  const low = place.front[0][1] - 500;
  const { levels } = dry();
  const under = [0, 100, 200].map(up => ({ ...levels[0]!, z: low + up, dew: levels[0]!.temp }));
  const air = dry({ ground: low - 300, levels: [...under, ...levels], cover: { ...NONE, all: 1, low: 1 } });
  const [{ hi } = { hi: 0 }] = read(air).decks;
  expect(draw(air)).not.toContain('class="cloud-layer"');
  const decided = draw(air, { marks: { cloud: { verdict: 'care', value: hi } } });
  expect(decided).toContain('class="cloud-layer"');
  expect(decided).toMatch(new RegExp(`data-part="cloud-top">.*>${Math.round(hi)}<`));
});

describe('the winds of launch and landing', () => {
  /** The way each arrow points, and the number of windsocks seen from their end. */
  const signs = (from: number) => {
    const wind = { speed: 5, from };
    const svg = draw(dry(), { launchWind: { ...wind, gust: 8 }, landingWind: wind });
    const [, tail, tip] = /class="launch-wind"[^>]* d="M([\d.]+) [\d.]+H([\d.]+)M/.exec(svg) ?? [];
    const [, turn] = /rotate\((\d+)\)[^>]*><path class="wind-arrow"/.exec(svg) ?? [];
    const ways = [tail && (Number(tip) > Number(tail) ? 'right' : 'left'), turn && { 450: 'right', 270: 'left' }[turn]];
    return [...ways, svg.split('class="sock-ring"').length - 1];
  };
  const { faces } = place;
  it('blow from the valley, from the ridge or across, as seen from the side', () => {
    const across = [undefined, undefined, 2];
    expect([0, 59, 60, 101, 102, 180].map(angle => signs(faces! + angle))).toEqual([
      ['right', 'right', 0],
      ['right', 'right', 0],
      across,
      across,
      ['left', 'left', 0],
      ['left', 'left', 0]
    ]);
  });
  it('come through their direction on the compass', () => {
    const launch = { ...place, sectors: [0, 2, 0, 0, 0, 0, 0, 0] } as const;
    const svg = draw(dry(), { launchWind: { speed: 5, from: 45, gust: null } }, launch);
    expect(svg).toMatch(/rotate\(45\)"><path class="needle" d="M0 -17V2/);
  });
});
describe('a wind that failed a check', () => {
  const launch = { ...place, sectors: [0, 0, 0, 1, 2, 1, 0, 0] } as const;
  const behind = { launchWind: { speed: 4, from: place.faces! + 180, gust: 6 } };
  const verdictOf = (svg: string, name: string): string | undefined =>
    new RegExp(`class="${name}"[^>]*data-verdict="(\\w+)"`).exec(svg)?.[1];
  it('from the wrong direction colours the arrow and the compass, and only a strong one its number', () => {
    const look = (marks: NowFrame['marks']) => {
      const svg = draw(dry(), { ...behind, marks }, launch);
      return ['launch-wind', 'needle', 'on-plate'].map(name => verdictOf(svg, name));
    };
    expect(look({ from: { verdict: 'no' } })).toEqual(['no', 'no', undefined]);
    expect(look({ wind: { verdict: 'care' } })).toEqual([undefined, undefined, 'care']);
  });
  it('above launch has an arrow and its speed over the ridge', () => {
    const above = (value?: number) => draw(dry(), { marks: { aloft: { verdict: 'care', value } } });
    const [, art] = /data-part="aloft">(.*?)<\/g><\/g>/.exec(above(12))!;
    expect(art).toMatch(/class="wind-arrow" data-verdict="care".*class="on-plate"[^>]*>43</);
    /* the forecast can warn without a value */
    expect(above()).toMatch(/data-part="aloft"/);
    expect(above()).not.toContain('class="on-plate"');
  });
  it('in the lee of the ridge leaves the number of the wind on launch', () => {
    const svg = draw(dry(), { ...behind, marks: { lee: { verdict: 'no', value: 14 } } });
    expect(svg).toMatch(/data-part="wind">.*>14<tspan[^>]*>22</);
    expect(svg).toMatch(/data-part="lee">.*>50</);
  });
});
it('has the climb rate in place of the top if that is over the limit', () => {
  const lift = { ...hour(13).lift, climb: 4.2 };
  const plates = (marks: NowFrame['marks']): string[] =>
    [...draw(hour(13, { lift }), { marks }).matchAll(/class="(?:on-plate|number)"[^>]*>([\d.]+)</g)].map(
      ([, text]) => text!
    );
  expect(plates({})).not.toContain('4.2');
  expect(plates({ lift: { verdict: 'care', value: 4.2 } })).toContain('4.2');
});

it('has a question mark at a landing that is not known', () => {
  const landingOf = (svg: string): string | undefined => /data-part="land">(.*?)<\/g>/.exec(svg)?.[1];
  const nowhere = { ...place, landing: null };
  expect(landingOf(paintNow(read(dry()), nowhere, frame))).toMatch(/class="flag".*>\?</);
});
describe('numbers', () => {
  type Box = readonly [words: string, left: number, right: number, top: number, bottom: number];
  const boxes = (svg: string): readonly Box[] =>
    [...svg.matchAll(/<text([^>]*) x="([-\d.]+)" y="([-\d.]+)">([^<]*)(?:<tspan[^>]*>([^<]*))?/g)].map(
      ([, tag, x, y, words, small = '']) => {
        const size = drawnScale[/data-size="([^"]+)"/.exec(tag!)![1] as DrawnSize];
        const wide = words!.length * size * 0.56 + small.length * 7;
        const anchor = /data-anchor="(\w+)"/.exec(tag!)?.[1];
        const left = Number(x) - { middle: wide / 2, end: wide, start: 0 }[anchor ?? 'start']!;
        return [`${words} ${small}`, left, left + wide, Number(y) - size * 0.7, Number(y)];
      }
    );
  const covered = (svg: string): string[] => {
    const all = boxes(svg);
    return all.flatMap(([a, l, r, t, b], i) =>
      all
        .slice(i + 1)
        .filter(([, left, right, top, bottom]) => l < right && left < r && t < bottom && top < b)
        .map(([other]) => `${a} / ${other}`)
    );
  };
  it.each([
    ['calm air', 0.3, 0],
    ['wind from the front', 4, 0],
    ['wind from the side', 4, 80],
    ['wind from behind', 4, 180],
    ['a storm from behind', 14, 170]
  ])('do not cover each other in %s', (_name, speed, angle) => {
    const launchWind = { speed, from: place.faces! + angle, gust: speed + 4 };
    const lee: NowFrame['marks'] = { lee: { verdict: 'no', value: 14 } };
    const above: NowFrame['marks'] = { aloft: { verdict: 'care', value: 14 } };
    const bases = Array.from({ length: 28 }, (_, i) => place.launch + 100 + i * 50);
    for (const h of [132, 186, 236, 300])
      for (const [i, base] of bases.entries()) {
        const all = i % 2 ? 0.2 : 0.7;
        const lift = { ...hour(13).lift, top: base, base, cloudTop: base + 400 };
        const svgs = [{}, above, ...(angle > 101 ? [lee] : [])].map(marks =>
          draw(hour(13, { lift, cover: { ...NONE, all, low: all } }), { h, launchWind, marks })
        );
        expect(svgs.flatMap(covered), `base ${base}, ${h} px`).toEqual([]);
      }
  });
});
