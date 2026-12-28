/** The windgram against forecasts with known values. */
import { describe, expect, it } from 'vitest';
import { IMPERIAL, kmh, METRIC } from '@av/pilot';
import { endScrub, scrubTo, startScrub } from '../src/core/clockwork.ts';
import { beat } from '../src/core/frames.ts';
import { act } from '../src/core/run.ts';
import { S } from '../src/core/state.ts';
import { firstHour, lastHour, setDayHours } from '../src/core/time.ts';
import { axis } from '../src/paint/sky/axis.ts';
import { cameraAt, stripAt } from '../src/paint/sky/camera.ts';
import { sky } from '../src/paint/sky/index.ts';
import { eachHour, find, findAll, go, has, nameOf, NOON, open, pass, settle, textOf, textsOf, use } from './app.ts';
import { SEEGRUBE, TOW_FIELD } from './screens.ts';
import { calm, calmWeek, type Weather } from './weather.ts';

describe('the windgram', () => {
  it('of the next launch has its values at the height that was touched in this one, and a launch opened from the map does not', async () => {
    await open('open:elfer', 'page:windgram');
    S.probe = 2600;
    await go('open:seegrube');
    const next = [S.site?.id, S.probe, /^2600/.test(textOf('.values') ?? '')];
    await go('close', 'close', 'open:elfer');
    expect([next, S.probe]).toEqual([['seegrube', 2600, true], null]);
  });
  it('has one colour for one speed at every height, and the wind at launch in that of the limits', async () => {
    /* over the limits for a launch, and below what is strong in the air */
    use(calmWeek({ speed: 34, gust: kmh(34) }));
    await open('open:elfer', 'page:windgram');
    const verdicts = (query: string): readonly (string | undefined)[] => [
      ...new Set(findAll(`[data-section=windgram] .sky ${query}`).map(({ dataset }) => dataset['verdict']))
    ];
    expect(verdicts('.barb:not(.halo)')).toEqual([undefined]);
    expect(verdicts('.on-plate')).toEqual(expect.arrayContaining(['no', undefined]));
  });
  it('has the values at launch in the colour of the gusts', async () => {
    use(calmWeek({ speed: 10, gust: kmh(60) }));
    await open('open:elfer', 'page:windgram');
    expect(has('.values [data-verdict="no"]')).toBe(true);
  });
  it('has the arrow of the wind in the colour of its direction', async () => {
    const colours = new Map<number, string | undefined>();
    for (const from of [0, 45, 90, 135, 180, 225, 270, 315]) {
      use(eachHour(hour => calm(hour, { from, speed: 14, gust: 4 })));
      await open('open:elfer');
      colours.set(S.site!.sectors[from / 45]!, find('.sky .needle').dataset['verdict']);
    }
    expect(Object.fromEntries(colours)).toEqual({ 0: 'no', 1: 'care', 2: undefined });
  });
  it('names what is at the touched height, with its depth or its rate', async () => {
    const valuesAt = async (z: number, weather: Weather): Promise<string | undefined> => {
      use(eachHour(hour => calm(hour, weather)));
      await open('open:elfer', 'page:windgram');
      S.probe = z;
      await settle();
      return textOf('.values > div');
    };
    const lift = { top: 2600, climb: 2, base: 2600, cloudTop: 3400, clouds: 'cumulus' } as const;
    expect(await valuesAt(2800, { lift })).toMatch(/Cumulus \d+ m deep$/);
    expect(await valuesAt(1800, { rain: 2 })).toMatch(/Rain 2\.0 mm\/h$/);
  });
  it('has the climb rate of every height as bands of colour', async () => {
    await open('open:elfer', 'page:windgram');
    const colours = new Set(findAll('[data-section=windgram] [data-lift]').map(({ dataset }) => dataset['lift']));
    expect(colours.size).toBeGreaterThan(2);
  });
  it('has no wind behind the numbers of the lift', async () => {
    await open(SEEGRUBE, 'page:windgram');
    const covered: string[] = [];
    for (const hour of [11, 12, 13, 14, 15, 16]) {
      S.t = 48 + hour;
      await settle();
      const [top] = findAll('[data-section=windgram] .number[data-lift]');
      const [x, y] = [Number(top!.getAttribute('x')), Number(top!.getAttribute('y'))];
      for (const barb of findAll('[data-section=windgram] .barb:not(.halo)')) {
        const [right, down] = /translate\(([\d.-]+) ([\d.-]+)/
          .exec(barb.parentElement!.getAttribute('transform')!)!
          .slice(1)
          .map(Number);
        const beside = (right! - x) * (top!.getAttribute('text-anchor') === 'end' ? -1 : 1);
        if (beside > 0 && beside < 36 && down! > y - 14 && down! < y + 20) covered.push(`${hour}:00`);
      }
    }
    expect(covered).toEqual([]);
  });
  it('leaves room for the windsock just below a round height', async () => {
    await open('open:elfer', 'page:windgram');
    const scale = { lo: 1200, hi: 3700, flat: false };
    const labels = axis({ spot: S.site!, w: 390, h: 370, scale, y: z => (scale.hi - z) * 0.13 }, 42);
    expect(labels).toContain('>2500<');
    expect(labels).not.toContain('>2000<');
  });
  it('has round heights AGL, in metres and in feet', async () => {
    const numbersIn = async (units: typeof S.units): Promise<readonly string[]> => {
      await open('open:elfer', 'page:windgram', 'above');
      S.units = units;
      await settle();
      return textsOf('.story .axis-number').filter(text => text.startsWith('+'));
    };
    expect([await numbersIn(METRIC), await numbersIn(IMPERIAL)]).toEqual([
      ['+500', '+1000', '+1500', '+2000', '+2500'],
      ['+2k', '+4k', '+6k', '+8k']
    ]);
  });
  it('reaches the freezing level, unless that makes the weather below it small', async () => {
    const hasLevelAt = async (freezing: number): Promise<boolean> => {
      use(
        eachHour(hour => {
          const levels = hour.levels.map(level => ({ ...level, temp: (freezing - level.z) / 150 }));
          return calm({ ...hour, levels });
        })
      );
      await open('open:elfer', 'page:windgram');
      return has('[data-section=windgram] .freezing-level');
    };
    /* the lift ends at 3600 m */
    expect([await hasLevelAt(3300), await hasLevelAt(4400), await hasLevelAt(6000)]).toEqual([true, true, false]);
  });
  it('has the highest and the strongest lift of each of three days, and their airspace', async () => {
    const lifts: Readonly<Record<number, readonly [top: number, climb: number]>> = { 13: [2300, 3.4], 15: [3600, 3] };
    use(
      eachHour((hour, t) => {
        const [top, climb] = t < 48 ? (lifts[t % 24] ?? [2500, 2]) : [2900, 4];
        return calm(hour, { lift: { ...hour.lift, top, climb } });
      })
    );
    await open('open:elfer', 'span:3');
    const tops = textsOf('.sky-names .number');
    expect([tops, textsOf('.story .climb-number')]).toEqual([
      ['3600', '3600', '2900'],
      ['3.4', '3.4', '4.0']
    ]);
    await go('back', SEEGRUBE, 'span:3');
    const zones = (): readonly string[] => textsOf('.story .on-zone');
    const three = zones();
    await go('span:1');
    expect(three.length).toBeGreaterThan(0);
    expect(zones()).toEqual(three);
  });
  it('has the winds of a short day at hours that it has', async () => {
    await open('open:elfer', 'page:windgram');
    const [first, last] = [firstHour(), lastHour()];
    const shot = { open: 1, w: 720, h: 300, t: NOON, shown: { from: 0, span: 3 }, change: null } as const;
    const columnsIn = (from: number, to: number): readonly number[] => {
      setDayHours(from, to);
      const page = Object.assign(document.createElement('div'), { innerHTML: sky(S.site!, shot).still });
      return [...page.querySelectorAll('.sky-names > g')].map(day => {
        const barbs = [...day.querySelectorAll('.barb:not(.halo)')];
        return new Set(
          barbs.map(({ parentElement }) => /\(([\d.]+)/.exec(parentElement!.getAttribute('transform')!)![1])
        ).size;
      });
    };
    expect([columnsIn(6, 20), columnsIn(9, 15)]).toEqual([
      [3, 3, 3],
      [2, 2, 2]
    ]);
    setDayHours(first, last);
  });
  it('covers no number of three days with an airspace or with the time line', async () => {
    await open('day:2', SEEGRUBE, 'span:3');
    const story = (query: string): readonly Element[] => findAll(`.story ${query}`);
    const numbers = (el: Element, ...names: readonly string[]): readonly number[] =>
      names.map(name => Number(el.getAttribute(name)));
    /* 11 px high, and here 24 px of its width */
    const tops = story('.sky-names .number').map(top => {
      const [x, y] = numbers(top, 'x', 'y') as [number, number];
      const at = x + Number(/\(([\d.-]+)/.exec(top.parentElement!.getAttribute('transform')!)![1]);
      return [at - 12, y - 11, at + 12, y] as const;
    });
    const isOn = (one: readonly number[], other: readonly number[]): boolean =>
      one[0]! < other[2]! && one[2]! > other[0]! && one[1]! < other[3]! && one[3]! > other[1]!;
    const plates = story('.zone-plate').map(plate => {
      const [x, y, w, h] = numbers(plate, 'x', 'y', 'width', 'height') as [number, number, number, number];
      return [x, y, x + w, y + h];
    });
    const lines: (readonly number[])[] = [];
    for (const hour of [12, 13, 14, 15, 16]) {
      S.t = 48 + hour;
      await settle();
      const parts = story('.time-line:not(.halo)').map(line =>
        /M([\d.]+) ([\d.]+)V([\d.]+)/.exec(line.getAttribute('d')!)!
      );
      lines.push(...parts.map(([, x, from, to]) => [Number(x), Number(from), Number(x), Number(to)]));
    }
    expect([tops.length, plates.length > 0, lines.length > 5]).toEqual([3, true, true]);
    expect([...plates, ...lines].filter(area => tops.some(top => isOn(top, area)))).toEqual([]);
  });
  it('keeps its three days while the open one is among them', async () => {
    const days = (): readonly string[] => textsOf('.story .day-name');
    await open('day:3', 'open:elfer', 'page:windgram', 'span:3');
    const three = days();
    expect(three).toHaveLength(3);
    for (const day of [2, 4]) {
      await go(`day:${day}`);
      expect(days()).toEqual(three);
    }
    await go('day:5');
    expect(days().slice(0, 2)).toEqual(three.slice(1));
  });
  it('has the days at the places of the ones before while they move', () => {
    const [one, three] = ([1, 3] as const).map(span =>
      cameraAt({ open: 1, w: 390, day: 3, hour: 13, shown: { from: span === 1 ? 3 : 2, span } })
    );
    const at = (share: number, hour: number): number => {
      const { x, scale } = stripAt(one!, three!, 3, share);
      return x + scale * three!.xOf(3)(hour);
    };
    for (const hour of [9, 18]) {
      expect(at(0, hour)).toBeCloseTo(one!.xOf(3)(hour), 6);
      expect(at(1, hour)).toBeCloseTo(three!.xOf(3)(hour), 6);
    }
  });
  it('opens one day into three from its place, without another drawing on the way', async () => {
    const line = (): number => Number(/^M([\d.]+)/.exec(find('.time-line').getAttribute('d')!)![1]);
    await open('day:3', 'open:elfer', 'page:windgram');
    const one = line();
    S.still = false;
    act('span:3');
    await pass(20);
    const days = find('.sky-days');
    const [first, start] = [line(), days.style.transform];
    await pass(100);
    const [second, next] = [line(), days.style.transform];
    expect(find('.sky-days')).toBe(days);
    expect(new Set([start, next, '']).size).toBe(3);
    await pass(1000);
    expect(find('.sky-days').style.transform).toBe('');
    const all = [one, first, second, line()];
    expect(all).toEqual(all.toSorted((a, b) => a - b));
  });
  it('keeps the static sky-art SVG unchanged across scrub ticks and preserves airspace chip z-order', async () => {
    await open(SEEGRUBE, 'page:windgram');
    const stillChild = find('.sky-art').firstChild;
    const stillLabel = nameOf('.sky-art');
    const nowLabelBefore = nameOf('.sky-now');
    expect(stillLabel).toBe('Seegrube, the day.');
    expect(nowLabelBefore).toMatch(/13:00:/);

    /* airspace fills stay in .sky-art; in .sky-now, day winds paint below airspace chips and time-line */
    expect(has('.sky-art .airspace-area')).toBe(true);
    const nowHtml = find('.sky-now').innerHTML;
    const barbAt = nowHtml.indexOf('class="barb');
    const chipAt = nowHtml.indexOf('class="zone-chip');
    const lineAt = nowHtml.indexOf('class="time-line');
    expect(barbAt).toBeGreaterThan(-1);
    expect(chipAt).toBeGreaterThan(barbAt);
    expect(lineAt).toBeGreaterThan(chipAt);

    startScrub();
    for (const hour of [11.2, 13.4, 15.6]) {
      scrubTo(0, hour);
      beat();
      await settle();
      expect(find('.sky-art').firstChild).toBe(stillChild);
      expect(nameOf('.sky-art')).toBe(stillLabel);
    }
    expect(nameOf('.sky-now')).not.toBe(nowLabelBefore);
    endScrub();
    await settle();

    /* 3-day view also keeps .sky-art untouched across scrub ticks within the shown days */
    await go('span:3');
    const threeChild = find('.sky-art').firstChild;
    expect(nameOf('.sky-art')).toBe('Seegrube, three days.');
    startScrub();
    scrubTo(1, 14.3);
    beat();
    await settle();
    expect(find('.sky-art').firstChild).toBe(threeChild);
    endScrub();
  });
});
it('has every height at a tow field above the field', async () => {
  /* a QNH reads like a height */
  use(eachHour(hour => ({ ...hour, pressure: null })));
  for (const page of [[], ['page:windgram'], ['page:meteogram'], ['span:3']]) {
    await open(TOW_FIELD, ...page);
    const heights = textsOf('svg :is(.number, .axis-number, .on-zone, .on-plate)').flatMap(
      text => /[+−]?[\d,]{3,}$/.exec(text) ?? []
    );
    expect(heights.length, page.join()).toBeGreaterThan(1);
    expect(heights.filter(text => !text.startsWith('+'))).toEqual([]);
  }
});
