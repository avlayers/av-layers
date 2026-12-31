/** The picture of an hour shows every cloud that the call reports, and its numbers fit in. */
import { describe, expect, it } from 'vitest';
import { drawnScale, type DrawnSize } from '@av/tokens';
import { hill, hour } from '../../../../air/test/make.ts';
import { type NowFrame, paintNow } from '../../index.ts';
import { read, type Hour } from '@av/air';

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
  gust: v => String(Math.ceil(v * 3.6)),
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

describe('the wind of launch', () => {
  /** The way the windsock blows, seen from the side or from its end, and the side of the number. */
  const sign = (from: number): readonly string[] => {
    const svg = draw(dry(), { launchWind: { speed: 5, from, gust: 8 } });
    const [, pole, number] = /data-part="wind">.*?<g transform="translate\(([\d.]+).*?x="([\d.]+)"/.exec(svg)!;
    const way = /scale\(-1 1\)[^"]*"><path class="sock"/.test(svg) ? 'left' : 'right';
    return [svg.includes('class="sock-ring"') ? 'across' : way, Number(number) < Number(pole) ? 'in front' : 'behind'];
  };
  const { faces } = place;
  it('blows from the valley, from the ridge or across, as seen from the side', () => {
    const [up, across, down] = [
      ['right', 'in front'],
      ['across', 'in front'],
      ['left', 'behind']
    ];
    const signs = [0, 59, 60, 101, 102, 180].map(angle => sign(faces! + angle));
    expect(signs).toEqual([up, up, across, across, down, down]);
  });
  it('comes through its direction on the compass', () => {
    const launch = { ...place, sectors: [0, 2, 0, 0, 0, 0, 0, 0] } as const;
    const svg = draw(dry(), { launchWind: { speed: 5, from: 45, gust: null } }, launch);
    expect(svg).toMatch(/rotate\(45\)"><path class="needle" d="M0 -17V2/);
  });
});
it('has the class and the limit of the lowest airspace over launch, clear of the number of the clouds', () => {
  const zone = (from: number, label: string) => ({ name: 'Zone', kind: 'ctl', from, to: 5000, label }) as const;
  const zones = [zone(2900, 'C 2900'), zone(2300, 'D 2300'), zone(place.launch - 200, 'E 1400')];
  const svg = draw(hour(13), {}, { ...place, airspace: zones });
  expect([...svg.matchAll(/class="airspace-name"[^>]*>([^<]*)</g)].map(([, words]) => words)).toEqual(['D 2300']);
});
describe('a wind that failed a check', () => {
  const launch = { ...place, sectors: [0, 0, 0, 1, 2, 1, 0, 0] } as const;
  const behind = { launchWind: { speed: 4, from: place.faces! + 180, gust: 6 } };
  const verdictOf = (svg: string, name: string): string | undefined =>
    new RegExp(`class="${name}"[^>]*data-verdict="(\\w+)"`).exec(svg)?.[1];
  it('from the wrong direction colours the compass, and only a strong one its number', () => {
    const look = (marks: NowFrame['marks']) => {
      const svg = draw(dry(), { ...behind, marks }, launch);
      return ['needle', 'on-plate'].map(name => verdictOf(svg, name));
    };
    expect(look({ from: { verdict: 'no' } })).toEqual(['no', undefined]);
    expect(look({ wind: { verdict: 'care' } })).toEqual([undefined, 'care']);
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
it('has the top of the lift with the climb rate beside it', () => {
  const lift = { ...hour(13).lift, climb: 4.2 };
  expect(draw(hour(13, { lift }))).toMatch(/class="number"[^>]*>[\d,]+<tspan[^>]*>4\.2</);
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
  it('leave the sky behind the launch to a strong wind above it', () => {
    const launchWind = { speed: 13.6, from: place.faces! + 180, gust: null };
    const leftOf = (marks: NowFrame['marks']) =>
      spans(draw(dry(), { launchWind, marks })).find(([words]) => words.startsWith('49'))![1];
    expect(leftOf({})).toBeGreaterThan(W / 2);
    expect(leftOf({ aloft: { verdict: 'no', value: 17 } })).toBeLessThan(W / 2);
  });
});
