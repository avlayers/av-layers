// @vitest-environment happy-dom
/** Numbers and words on the pages, against a forecast with known values. */
import { afterEach, describe, expect, it } from 'vitest';
import { LOWEST_WIND, mapReading, ready, valueOf, type Extent, type Feed, type Run } from '@av/feed';
import { distance, IMPERIAL, kmh, METRIC, type Box, type Pos, type Units } from '@av/pilot';
import type { Hour } from '@av/sky';
import { mix } from '@av/sky/math';
import { assess } from '../src/core/assessment.ts';
import { clockNow } from '../src/core/clock.ts';
import { connect } from '../src/core/feed.ts';
import { hourAt, landingAt } from '../src/core/forecast.ts';
import { limitsNow } from '../src/core/limits.ts';
import { S } from '../src/core/state.ts';
import { dayHours } from '../src/core/time.ts';
import { throughTheDay } from '../src/launch/through.ts';
import { nearest } from '../src/live/stations.ts';
import { momentOf } from '../src/paint/moment.ts';
import { checksOf } from './checks.ts';
import { finger } from './hand.ts';
import { changed, NOON, openPhone, quietly, withHours } from './phone.ts';
import { SCREENS } from './screens.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
const find = (selector: string): HTMLElement => root.querySelector<HTMLElement>(selector)!;
const labelOf = (selector: string): string => find(selector).getAttribute('aria-label') ?? '';
afterEach(() => {
  connect(feed);
});
/** The sample with one wind at every height, m/s to the east and to the north. */
const blown = (hour: Hour, u: number, v: number): Hour => ({
  ...hour,
  ...{ u, v, gust: Math.hypot(u, v) },
  levels: hour.levels.map(level => ({ ...level, u, v }))
});
const inWind = (u: number, v: number): Feed => withHours(feed, hour => hour && blown(hour, u, v));
async function show(source: Feed, acts: readonly string[]): Promise<void> {
  connect(source);
  await phone.walk(acts);
}

describe('a route to the east', () => {
  const [A, B]: readonly Pos[] = [
    [195_900, 128_900],
    [196_000, 128_900]
  ];
  const drawn = ['route', `tap:${A!.join()}`, `tap:${B!.join()}`, 'route-page:legs'];
  it('has a headwind from the east, which is a care, and a tailwind from the west', async () => {
    await show(inWind(kmh(-18), 0), drawn);
    expect(labelOf('.leg')).toContain('headwind 18');
    expect(find('.leg > span').dataset['verdict']).toBe('care');
    await show(inWind(kmh(18), 0), drawn);
    expect(labelOf('.leg')).toContain('tailwind 18');
    expect(find('.leg > span').dataset['verdict']).toBeUndefined();
  });
  it('marks the hours with too much wind for a landing', async () => {
    const { land } = limitsNow();
    const windy = withHours(
      feed,
      (hour, { t }) => hour && { ...blown(hour, t % 24 >= 16 ? land * 1.1 : 1, 0), storm: 0 }
    );
    await show(windy, [...drawn.slice(0, 3), 'route-page:group']);
    expect(root.querySelectorAll('.warning[data-verdict=care]')).toHaveLength(
      dayHours().filter(hour => hour >= 16).length
    );
  });
  it('tells the driver a time from before the landing until after it', async () => {
    await show(inWind(2, 0), [...drawn.slice(0, 3), 'show:driver']);
    const [landing, span] = [...find('.driver-when').childNodes].map(({ textContent }) => textContent!);
    const minutes = (text: string): number[] =>
      [...text.matchAll(/(\d+):(\d+)/g)].map(([, hour, minute]) => Number(hour) * 60 + Number(minute));
    const [at] = minutes(landing!);
    const [from, to] = minutes(
      [...find('.driver-when').childNodes]
        .slice(1)
        .map(node => node.textContent)
        .join('')
    );
    expect(span).toBeTruthy();
    expect([at! - from! >= 20, to! - at! >= 20]).toEqual([true, true]);
  });
});

it('names the wind along a glide', async () => {
  await show(inWind(kmh(12), 0), ['open:elfer', 'glide']);
  const [x, y] = S.site!.at;
  const windTo = async (goal: Pos): Promise<string> => {
    S.glide = { ...S.glide, goal };
    await phone.settle();
    return labelOf('[data-act=glide-wind]');
  };
  expect(await windTo([x + 30, y])).toMatch(/^Tailwind/);
  expect(await windTo([x - 30, y])).toMatch(/^Headwind/);
});

describe('a launch', () => {
  it('has the glide ratio to its landing', async () => {
    await phone.walk(['open:elfer', 'page:info']);
    const spot = S.site!;
    const landing = valueOf(landingAt(spot))!;
    const ratio = distance(spot.at, landing.at) / (spot.alt - landing.alt);
    expect(find('[data-hold^="Glide to reach the landing"]').firstChild!.textContent).toBe(ratio.toFixed(1));
  });
  it('shows the highest lift of an hour that can be flown in the week', async () => {
    /* the best lift is while the wind is far over the limit */
    const windy = withHours(feed, (hour, { t }) => {
      if (!hour) return hour;
      const isGale = t === 15;
      const wind = { u: isGale ? -25 : -1, v: isGale ? -25 : -1 };
      const levels = hour.levels.map(level => ({ ...level, ...wind }));
      const lift = { ...hour.lift, top: isGale ? 3600 : 2500, climb: 2, base: null };
      return { ...hour, ...wind, gust: null, storm: 0, lift, levels };
    });
    await show(windy, ['open:elfer']);
    S.still = true;
    await phone.go('week');
    const tops = [...root.querySelectorAll('.story .number')].map(({ textContent }) => textContent);
    expect([tops.includes('2500'), tops.includes('3600')]).toEqual([true, false]);
  });
  it('has round heights above launch, also in feet', async () => {
    const numbers = async (units: Units): Promise<(string | null)[]> => {
      await phone.walk(['open:elfer', 'page:sky', 'above']);
      S.units = units;
      await phone.settle();
      return [...root.querySelectorAll('.story .axis-number')].map(({ textContent }) => textContent);
    };
    expect([await numbers(METRIC), await numbers(IMPERIAL)]).toEqual([['+1000'], ['+3k', '+6k']]);
  });
  it('has the wind above launch in the checks, not that on launch', async () => {
    const gale = withHours(
      feed,
      hour =>
        hour && {
          ...hour,
          u: 2,
          v: 0,
          gust: 3,
          levels: hour.levels.map(level => ({ ...level, u: level.z > 2300 ? 15 : 2, v: 0 }))
        }
    );
    await show(gale, ['open:elfer', 'page:why']);
    const { above, wind } = assess(S.site!, S.t).facts!;
    expect(above! / wind!.speed).toBeGreaterThan(3);
    expect(checksOf(root)['Wind above, or over the ridge from behind']).toContain(String(Math.round(above! * 3.6)));
  });
  it('draws the limit for gusts at the top of a bar with such gusts', async () => {
    await show(inWind(limitsNow().gust, 0), ['open:elfer', 'page:why']);
    const bar = find('.wind-bar');
    const [limit] = [...root.querySelectorAll('.limit-line')].map(
      line => /M[\d.]+ ([\d.]+)/.exec(line.getAttribute('d')!)![1]
    );
    expect(Number(limit)).toBeCloseTo(Number(bar.getAttribute('y')), 0);
  });
  it('has the wind of each height in the sounding', async () => {
    const sheared = withHours(
      feed,
      hour => hour && { ...hour, levels: hour.levels.map(level => ({ ...level, u: level.z / 300, v: 0 })) }
    );
    await show(sheared, ['open:elfer', 'page:sound']);
    const speeds = [...root.querySelectorAll('[data-section=sound] .on-plate')].map(({ textContent }) =>
      Number(textContent)
    );
    expect(new Set(speeds.filter(speed => speed > 10)).size).toBeGreaterThan(3);
  });
  it('draws the freezing level of every hour', async () => {
    await phone.walk(['open:elfer', 'page:sound']);
    const warming = withHours(
      feed,
      (hour, { t }) =>
        hour && { ...hour, levels: hour.levels.map(level => ({ ...level, temp: 25 + (t % 24) - level.z / 130 })) }
    );
    connect(warming);
    const [, line] = /data-of="freezing" d="([^"]+)"/.exec(throughTheDay(S.site!, 390))!;
    const heights = [...line!.matchAll(/[ML][\d.]+ ([\d.]+)/g)].map(([, y]) => y);
    expect(new Set(heights).size).toBe(dayHours().length);
  });
  it('has values between those of two hours at half past', async () => {
    await phone.walk(['open:elfer']);
    const spot = S.site!;
    const [before, after] = [NOON, NOON + 1].map(t => hourAt(spot, t)!.gust!) as [number, number];
    expect(momentOf(spot, NOON + 0.5).gust).toBeCloseTo(mix(before, after, 0.5), 6);
  });
});

it('gives every height at a tow field above the field', async () => {
  for (const page of ['', 'page:sky', 'page:why', 'week']) {
    await phone.walk([...SCREENS['tow field']!.slice(0, 1), ...(page ? [page] : [])]);
    const heights = [...root.querySelectorAll('svg :is(.number, .axis-number, .on-zone, .on-plate)')].flatMap(
      ({ textContent }) => /[+−]?[\d,]{3,}$/.exec(textContent) ?? []
    );
    expect(heights.length, page).toBeGreaterThan(1);
    expect(
      heights.filter(text => !text.startsWith('+')),
      page
    ).toEqual([]);
  }
});
describe('measured wind', () => {
  it('comes from stations up to 15 km away', async () => {
    await phone.walk(['open:elfer']);
    const far = valueOf(nearest(S.site!, 50))!.map(({ metres }) => metres);
    expect(Math.max(...far)).toBeGreaterThan(5000);
    expect(Math.max(...far)).toBeLessThan(23_000);
  });
  it('is stronger or weaker than the forecast', async () => {
    const difference = async (more: number): Promise<string> => {
      connect(
        changed(feed, {
          observed: () =>
            ready(
              dayHours().map(hour => {
                const forecast = hourAt(S.site!, hour - 24);
                const speed = Math.hypot(forecast?.u ?? 0, forecast?.v ?? 0) + more;
                return { at: clockNow().ms(hour - 24), speed, gust: null, from: 270 };
              })
            )
        })
      );
      await phone.walk(['open:elfer', 'page:live']);
      S.t = NOON - 24;
      await phone.settle();
      return labelOf('.difference');
    };
    expect(await difference(8)).toMatch(/stronger than forecast/);
  });
});

it('saves the area inside the frame', async () => {
  const boxes: Box[] = [];
  const areas = valueOf(feed.areas())!;
  const keep = (_name: string, extent: Extent): void => {
    if ('box' in extent) boxes.push(extent.box);
  };
  await show(changed(feed, { areas: () => ready({ ...areas, keep }) }), ['frame']);
  const { x, y, k } = S.map;
  await phone.go('area-keep');
  const [[x0, y0, x1, y1]] = boxes as [Box];
  expect([(x1 - x0) * k, (y1 - y0) * k, (x0 + x1) / 2, (y0 + y1) / 2]).toEqual(
    [S.areaSize, S.areaSize, x, y].map(value => expect.closeTo(value, 6))
  );
});

describe('the run of a forecast', () => {
  it('has its day if it is not from today', async () => {
    const cycle = clockNow().ms(-24 + 6);
    const old = (run: Run | null): Run | null => run && { ...run, cycle, late: true };
    const week: Feed['week'] = (...how) =>
      mapReading(feed.week(...how), one => ({ ...one, run: at => old(one.run(at)) }));
    await show(changed(feed, { week }), ['open:elfer', 'page:info']);
    expect(find('[data-hold="Forecast model"]').textContent).toContain('Wed 06:00');
    await phone.go('page:runs');
    expect(find('[data-section=runs] .hour-row').dataset['hold']).toBe('Newest run, Wed 06:00');
  });
});
describe('the height of the wind on the map', () => {
  it('stays the same when the reference changes', async () => {
    await phone.walk(['open:elfer']);
    const { alt } = S.site!;
    S.above = false;
    S.map.height = { kind: 'sea', metres: Math.round((alt + 700) / 100) * 100 };
    await phone.go('above');
    const { height } = S.map;
    expect(height).toEqual({ kind: 'ground', metres: expect.closeTo(700, -2) as number });
    await phone.go('above');
    expect(S.map.height).toEqual({ kind: 'sea', metres: expect.closeTo(alt + 700, -2) as number });
  });
  it('is the top of the lift at the top of the ruler, and the lowest wind at its foot', async () => {
    await phone.walk([]);
    Object.assign(S.map, { wind: true });
    await phone.settle();
    const ruler = find('[data-slide=height]');
    ruler.getBoundingClientRect = () => new DOMRect(0, 100, 44, 190);
    const heightAt = async (y: number) => {
      finger(ruler).down(20, 200).to(20, y).up();
      await phone.settle();
      return S.map.height;
    };
    expect([await heightAt(101), await heightAt(200), await heightAt(289)]).toEqual([
      { kind: 'top' },
      { kind: 'sea', metres: expect.any(Number) as number },
      LOWEST_WIND
    ]);
  });
});
