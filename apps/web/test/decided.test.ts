// @vitest-environment happy-dom
/** The meteogram and the picture show the value that decided a check. */
import { beforeEach, expect, it } from 'vitest';
import { kmh } from '@av/pilot';
import type { Hour } from '@av/sky';
import { blow, QUIET } from '../../../packages/pilot/test/noon.ts';
import { assess } from '../src/core/assessment.ts';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { LAYERS } from '../src/map/layers.ts';
import { picture } from '../src/paint/picture.ts';
import { windChip } from '../src/paint/windchip.ts';
import { rowsOf } from './rows.ts';
import { DRY, openPhone, quietly, withHours } from './phone.ts';

quietly();
const phone = await openPhone();
beforeEach(() => connect(phone.feed));

/** A calm dry hour with 12 km/h onto the slope at every height. */
const calm = (hour: Hour): Hour => ({
  ...hour,
  ...DRY,
  ...blow(45, 12),
  gust: kmh(18),
  cape: 0,
  lift: { top: 3000, climb: 2, base: null, cloudTop: null, clouds: 'none' },
  levels: hour.levels.map(level => ({ ...level, dew: level.temp! - 15, ...blow(45, 12) }))
});
async function show(change: (hour: Hour) => Partial<Hour>) {
  connect(
    withHours(phone.feed, hour => {
      if (!hour) return null;
      const quiet = calm(hour);
      return { ...quiet, ...change(quiet) };
    })
  );
  await phone.walk(['open:elfer', 'page:meteogram']);
  return rowsOf(phone.root);
}
/** The numbers on a plate in the picture, with their verdict: `12 no`. */
function plates(): readonly string[] {
  const art = document.createElement('div');
  art.innerHTML = picture(S.site!, S.t, assess(S.site!, S.t));
  return [...art.querySelectorAll('text[data-verdict]')].map(
    text => `${text.textContent} ${text.getAttribute('data-verdict')}`
  );
}
const ABOVE = 'Wind aloft or lee';

it('a warning of the forecast has its sign, and the wind on launch stays unmarked', async () => {
  const wind = await show(() => ({ risks: { ...QUIET, wind: 2 } }));
  expect(wind).toMatchObject({ [ABOVE]: 'strong wind aloft, no-go', 'Wind at launch': '12, gusts 18, in limits' });
  expect(plates()).toEqual([]);
  const gusts = await show(() => ({ risks: { ...QUIET, gust: 2 } }));
  expect(gusts).toMatchObject({ 'Wind at launch': 'strong gusts nearby, no-go' });
  expect(plates()).toEqual([]);
});
it('gusts over the limit mark the wind on launch', async () => {
  expect(await show(() => ({ gust: kmh(50) }))).toMatchObject({ 'Wind at launch': '12, gusts 50, no-go' });
  expect(plates()).toEqual(['1250 no']);
});
it('the lee side has the wind that decided, above the ground of the model', async () => {
  const rows = await show(({ levels }) => {
    const ground = S.site?.alt ?? 1780;
    return {
      ground: ground + 600,
      levels: levels.map(level => ({ ...level, ...(level.z > ground + 1100 ? blow(225, 40) : {}) }))
    };
  });
  expect(rows).toMatchObject({ [ABOVE]: '40, no-go' });
  expect(plates()).toEqual(['40 no']);
});
it('weak lift is lift in every part of the app or in none', async () => {
  const { root } = phone;
  const partsWith = async (climb: number) => {
    const rows = await show(({ lift }) => ({ lift: { ...lift, climb } }));
    const assessment = assess(S.site!, S.t);
    const arrows = root.querySelector('.head .chevrons')?.innerHTML ?? '';
    await phone.go('page:models');
    const tops = root.querySelector('[aria-label="Top of lift in each forecast"]')!.textContent;
    return {
      checks: rows['Climb rate'] !== '0, in limits',
      head: arrows.includes('l6-5'),
      picture: picture(S.site!, S.t, assessment).includes('data-part="lift"'),
      map: LAYERS.top.at!(assessment, S.site!) !== '–',
      models: !tops.includes('–')
    };
  };
  const [none, some] = [await partsWith(0.34), await partsWith(0.36)];
  expect([Object.values(none).some(Boolean), Object.values(some).every(Boolean)], JSON.stringify([none, some])).toEqual(
    [false, true]
  );
});
it('poor visibility has a row, and good visibility has none', async () => {
  const ROW = 'Surface visibility, km';
  expect(await show(() => ({ sight: 3200 }))).toMatchObject({ [ROW]: '3, marginal' });
  expect(await show(() => ({ sight: 12_000 }))).not.toHaveProperty(ROW);
});
it('a closed launch and dark hours have a row', async () => {
  await show(() => ({}));
  S.site = { ...S.site!, id: 'elfer-closed', closed: true };
  await phone.settle();
  expect(rowsOf(phone.root)).toMatchObject({ 'Closed to paragliders': 'no-go' });
  expect(await show(({ at }) => ({ at: at + 9 * 3_600_000 }))).toMatchObject({ Daylight: 'night, no-go' });
});
it('a storm is the value of its row, not the rain that comes with it', async () => {
  const row = async (storm: Hour['storm']) => (await show(() => ({ storm, rain: 8 })))['Rain and thunderstorms'];
  expect([await row(0), await row(3)]).toEqual(['8.0, no-go', 'storm, no-go']);
});
it('gusts below the mean wind are drawn as strong as the wind', async () => {
  const bars = async (gust: number): Promise<readonly string[]> => {
    await show(() => ({ ...blow(45, 20), gust: kmh(gust) }));
    const first = [...phone.root.querySelectorAll('.wind-bar, .gust-bar')].slice(0, 2);
    return first.map(bar => bar.getAttribute('class')!);
  };
  expect([await bars(30), await bars(5)]).toEqual([
    ['gust-bar', 'wind-bar below'],
    ['wind-bar', 'wind-bar']
  ]);
});
it('a wind from behind colours its arrow, not its number', async () => {
  const wind = await show(({ levels }) => ({ levels: levels.map(level => ({ ...level, ...blow(225, 12) })) }));
  expect(wind['Wind at launch']).toMatch(/no-go$/);
  expect(plates()).toEqual([]);
  const art = document.createElement('div');
  art.innerHTML = picture(S.site!, S.t, assess(S.site!, S.t));
  expect(art.querySelector<SVGElement>('.launch-wind')!.dataset['verdict']).toBe('no');
});
it('a wind on a plate has the colour of its gusts', () => {
  const verdictOf = (gust: number | null) =>
    /data-verdict="(\w+)"/.exec(windChip(100, 50, 1, { from: 45, speed: kmh(12) }, gust))?.[1];
  expect([kmh(18), null, kmh(60)].map(verdictOf)).toEqual([undefined, undefined, 'no']);
});
it('the wind at launch is the same in the sounding', async () => {
  /* the wind grows by 1 km/h every 10 m */
  const wind = await show(({ levels }) => ({
    levels: levels.map(level => ({ ...level, ...blow(45, (level.z - 1500) / 10) }))
  }));
  const own = /^\d+/.exec(wind['Wind at launch']!)![0];
  await phone.walk(['open:elfer', 'page:sounding']);
  const numbers = [...phone.root.querySelectorAll('[aria-label^="Sounding"] .on-plate')].map(
    ({ textContent }) => textContent
  );
  expect(numbers).toContain(own);
});
