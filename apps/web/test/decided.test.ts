// @vitest-environment happy-dom
/** The checks page and the picture show the value that decided a check. */
import { beforeEach, expect, it } from 'vitest';
import { kmh } from '@av/pilot';
import type { Hour } from '@av/sky';
import { blow, QUIET } from '../../../packages/pilot/test/noon.ts';
import { assess } from '../src/core/assessment.ts';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { LAYERS } from '../src/map/layers.ts';
import { picture } from '../src/paint/picture.ts';
import { checksOf } from './checks.ts';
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
  return checksOf(phone.root);
}
/** The numbers on a plate in the picture, with their verdict: `12 no`. */
function plates(): readonly string[] {
  const art = document.createElement('div');
  art.innerHTML = picture(S.site!, S.t, assess(S.site!, S.t));
  return [...art.querySelectorAll('text[data-verdict]')].map(
    text => `${text.textContent} ${text.getAttribute('data-verdict')}`
  );
}
const ABOVE = 'Wind above, or over the ridge from behind';

it('a warning of the forecast has its sign, and the wind on launch stays unmarked', async () => {
  const wind = await show(() => ({ risks: { ...QUIET, wind: 2 } }));
  expect(wind).toMatchObject({ [ABOVE]: 'strong wind above, no', 'Wind at launch': '12, gusts 18, in limits' });
  expect(plates()).toEqual([]);
  const gusts = await show(() => ({ risks: { ...QUIET, gust: 2 } }));
  expect(gusts).toMatchObject({ 'Wind at launch': 'strong gusts nearby, no' });
  expect(plates()).toEqual([]);
});
it('gusts over the limit mark the wind on launch', async () => {
  expect(await show(() => ({ gust: kmh(50) }))).toMatchObject({ 'Wind at launch': '12, gusts 50, no' });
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
  expect(rows).toMatchObject({ [ABOVE]: '40, no' });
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
  const ROW = 'Visibility near the ground, km';
  expect(await show(() => ({ sight: 3200 }))).toMatchObject({ [ROW]: '3, care' });
  expect(await show(() => ({ sight: 12_000 }))).not.toHaveProperty(ROW);
});
it('a closed launch and dark hours have a row', async () => {
  await show(() => ({}));
  S.site = { ...S.site!, id: 'elfer-closed', closed: true };
  await phone.settle();
  expect(checksOf(phone.root)).toMatchObject({ 'Closed to paragliders': 'no' });
  expect(await show(({ at }) => ({ at: at + 9 * 3_600_000 }))).toMatchObject({ Daylight: 'dark, no' });
});
