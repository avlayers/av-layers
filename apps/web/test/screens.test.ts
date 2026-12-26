/** Every screen: each button has a name, each tap a command, and no value is broken. On a phone, and side by side without any data. */
import { expect, it } from 'vitest';
import { LOADING } from '@av/feed';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { changed, DESKTOP, feed, find, fullFeed, open, resize, root, textsOf } from './app.ts';
import { faults } from './faults.ts';
import { SCREENS } from './screens.ts';

const screens = Object.entries(SCREENS);
/** The weeks of all launches take long to calculate. */
const FULL = changed({ launchWeeks: feed.launchWeeks }, fullFeed);
it.each(screens)('%s', async (_, acts) => {
  connect(FULL);
  await open(...acts);
  expect(faults(root)).toEqual([]);
});
const EMPTY = changed({
  week: () => LOADING,
  along: () => LOADING,
  hoursAt: () => LOADING,
  launchHours: () => LOADING,
  launchWeeks: () => LOADING,
  runs: () => LOADING
});
it.each(screens)('%s without data', async (_, acts) => {
  resize(DESKTOP);
  connect(EMPTY);
  await open(...acts);
  expect(faults(root)).toEqual([]);
});
it('opens what it says', async () => {
  const PAGE = '.page-names [aria-selected=true]';
  await open(...SCREENS['wave']!);
  expect([textsOf(PAGE), S.route.points.length]).toEqual([['Wave'], 4]);
  await open(...SCREENS['meteogram']!);
  expect([textsOf(PAGE), textsOf('.head h1')]).toEqual([['Meteogram'], [expect.stringContaining('Elfer')]]);
  await open(...SCREENS['on launch in 3D']!);
  expect(find('[data-act=stand]').getAttribute('aria-pressed')).toBe('true');
  await open(...SCREENS['tow field']!);
  expect([S.site?.id, S.site?.flat]).toEqual(['aying', true]);
});
