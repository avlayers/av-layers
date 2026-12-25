// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { S } from '../src/core/state.ts';
import { connect } from '../src/core/world.ts';
import { openPhone, quietly, sampleFeed } from './phone.ts';
import { SCREENS } from './screens.ts';

quietly();
const phone = await openPhone();
/** Every door of the feed that some screen went through. */
const asked = new Set<string | symbol>();
const watched = new Proxy(phone.feed, { get: (own, door) => asked.add(door) && Reflect.get(own, door) });
const open = (): (string | null)[] =>
  [...phone.root.querySelectorAll('.page-names [aria-selected=true]')].map(({ textContent }) => textContent);

it('has the right screen open', async () => {
  await phone.walk(SCREENS['wave']!);
  expect([open(), S.route.points.length]).toEqual([['Wave'], 4]);
  await phone.walk(SCREENS['checks']!);
  expect([open(), phone.root.querySelector('.head h1')?.textContent]).toEqual([
    ['Checks'],
    expect.stringContaining('Elfer')
  ]);
  await phone.walk(SCREENS['on launch in 3D']!);
  expect(phone.root.querySelector('[data-act=stand]')?.getAttribute('aria-pressed')).toBe('true');
  await phone.walk(SCREENS['tow field']!);
  expect([S.site?.id, S.site?.flat]).toEqual(['aying', true]);
});
connect(watched);
describe.each(Object.entries(SCREENS))('%s', (_name, acts) => {
  it('has a name for every button and a meaning for every tap', async () => {
    expect(await phone.walk(acts)).toEqual([]);
  });
  it('says so where the server has nothing', async () => {
    connect(sampleFeed({ gaps: true }));
    expect(await phone.walk(acts)).toEqual([]);
    connect(watched);
  });
});
it('has asked the feed everything it can answer', () => {
  /* `set` is the sample's own; `retry` waits for a tap where something failed */
  expect(Object.keys(phone.feed).filter(door => !asked.has(door))).toEqual(['retry', 'set']);
});
