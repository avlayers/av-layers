// @vitest-environment happy-dom
/** Each row and number comes from the model, the run or the hour that it names. */
import { afterEach, describe, expect, it } from 'vitest';
import { ready, valueOf, type Feed, type Field } from '@av/feed';
import { kmh } from '@av/pilot';
import type { Hour } from '@av/sky';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { throughTheDay } from '../src/launch/through.ts';
import { LAYERS } from '../src/map/layers.ts';
import { changed, DRY, openPhone, quietly, withHours } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
afterEach(() => {
  connect(feed);
});
/** The texts of a chart. */
const textsIn = (chart: string): readonly (string | null)[] =>
  [...root.querySelectorAll(`svg[aria-label^="${chart}"] text`)].map(({ textContent }) => textContent);
const hillsIn = (): readonly number[] =>
  [...root.querySelectorAll('.hour-row')].map(row => row.querySelectorAll('.hill').length);
/** The same wind at every height, m/s from the west. */
const inWind = (hour: Hour, u: number): Hour => ({
  ...hour,
  ...{ ...DRY, u, v: 0, gust: u },
  levels: hour.levels.map(level => ({ ...level, u, v: 0 }))
});

it('the page of the models has the hours, the lift and the gusts of each one', async () => {
  await phone.walk(['open:elfer']);
  const [fine, coarse] = valueOf(feed.runs(S.site!))!.map(({ model, gridKm }) => ({ model, grid: String(gridKm) }));
  connect(
    withHours(feed, (hour, { choice: { model } }) => {
      if (!hour) return hour;
      const isCoarse = model === coarse!.model;
      const lift = { ...hour.lift, top: isCoarse ? 2300 : 2700, climb: 1.5 };
      return { ...hour, ...DRY, lift, gust: kmh(isCoarse ? 21 : 14), rain: isCoarse ? 4 : 0 };
    })
  );
  await phone.walk(['open:elfer', 'page:models']);
  expect(textsIn('Top of lift')).toEqual(['2,700', fine!.grid, '2,300', coarse!.grid]);
  expect(textsIn('Gusts')).toEqual(['14', fine!.grid, '21', coarse!.grid]);
  expect(hillsIn().map(Boolean)).toEqual([true, false]);
});
it('the page of the runs has the hours and the wind of each one, and its age', async () => {
  connect(
    withHours(
      feed,
      (hour, { choice: { before = 0 } }) => hour && { ...inWind(hour, kmh(6 + before * 6)), rain: before && 4 }
    )
  );
  await phone.walk(['open:elfer', 'page:runs']);
  const winds = ['6', '0', '12', '−6', '18', '−12', '24', '−18', '30', '−24'];
  expect(textsIn('Wind 750 m above launch')).toEqual(['+750', ...winds]);
  expect(hillsIn().map(Boolean)).toEqual([true, false, false, false, false]);
});
describe('a number beside a sign', () => {
  it('is the difference of the ground of the model from the launch', async () => {
    await phone.walk(['open:elfer']);
    const { alt } = S.site!;
    const differenceAt = async (metres: number): Promise<string | undefined> => {
      connect(withHours(feed, hour => hour && { ...hour, ground: alt + metres }));
      await phone.walk(['open:elfer', 'page:info']);
      return root.querySelector('.place dt[aria-label^="Model terrain in"] + dd small')?.textContent;
    };
    expect([await differenceAt(100), await differenceAt(-200)]).toEqual(['+100', '−200']);
  });
  it('is the pressure at sea level', async () => {
    connect(withHours(feed, hour => hour && { ...hour, pressure: 900, ground: 980 }));
    await phone.walk(['open:elfer', 'page:sounding']);
    expect(throughTheDay(S.site!, 358)).toMatch(/QNH, hPa 101[1-3]"/);
  });
  it('is the ratio of the wing at the wing, and the needed one at the flag', async () => {
    await phone.walk(['open:elfer', 'glide']);
    const slope = root.querySelector('svg[aria-label^="Required glide ratio"]')!;
    const [, needed, available] = /ratio ([\d.]+), achievable ([\d.]+)/.exec(slope.getAttribute('aria-label')!)!;
    const texts = [...slope.querySelectorAll('text')].sort(
      (a, b) => Number(a.getAttribute('x')) - Number(b.getAttribute('x'))
    );
    expect(needed).not.toBe(available);
    expect(texts.map(({ textContent }) => textContent)).toEqual([needed, available]);
  });
  const legend = () => [...root.querySelectorAll('.key-steps u')].map(({ textContent }) => textContent);
  it('is the lower end of a step in the legend', async () => {
    await phone.walk(['layer:top']);
    expect(legend().map(Number)).toEqual(LAYERS.top.scale(1).steps);
  });
  it('of rising air follows the grid of the model', async () => {
    await phone.walk(['layer:vertical']);
    expect(legend()).toEqual(['−.3', '−.1', '', '.1', '.3', '.6', '1', '1.5']);
    const coarse: Partial<Feed> = { field: () => ready({ at: () => 0.1, strongest: 0.2 }) };
    connect(changed(feed, coarse));
    await phone.walk(['layer:vertical']);
    expect(legend()).toEqual(['−.04', '−.01', '', '.01', '.04', '.08', '.1', '.2']);
  });
});
it('the key names the model of a layer that the finest one lacks', async () => {
  const nameOf = async (field: Partial<Field>): Promise<string | null> => {
    connect(changed(feed, { field: () => ready({ at: () => 8000, ...field }) }));
    await phone.walk(['layer:sight']);
    return root.querySelector('.key b')!.textContent;
  };
  expect([await nameOf({}), await nameOf({ model: 'GFS' })]).toEqual(['Visibilitykm', 'VisibilityGFSkm']);
});
it('a saved area with a forecast from before today is marked as old', async () => {
  const areas = valueOf(feed.areas())!;
  const area = (id: string, hours: number) => ({
    ...areas.list[0]!,
    ...{ id, share: 1, stopped: false, made: feed.clock(S.site!).ms(13 - hours) }
  });
  await phone.walk(['open:elfer']);
  const kept: Partial<Feed> = { areas: () => ready({ ...areas, list: [area('new', 2), area('old', 24)] }) };
  connect(changed(feed, kept));
  await phone.walk(['show:offline']);
  const marks = [...root.querySelectorAll('.line[data-size=tall] small > span')].map(one =>
    one.hasAttribute('data-old')
  );
  expect(marks).toEqual([false, true]);
});
