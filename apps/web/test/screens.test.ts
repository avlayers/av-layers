// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { land, landNames } from '@av/tokens';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { eventually, openPhone, quietly, sampleFeed } from './phone.ts';
import { SCREENS } from './screens.ts';

quietly();
document.head.innerHTML = '<meta name="theme-color" content="">';
const phone = await openPhone();
/** The methods of the feed that were called. */
const asked = new Set<string | symbol>();
const watched = new Proxy(phone.feed, { get: (own, door) => asked.add(door) && Reflect.get(own, door) });
const open = (): (string | null)[] =>
  [...phone.root.querySelectorAll('.page-names [aria-selected=true]')].map(({ textContent }) => textContent);

it('opens every screen', async () => {
  await phone.walk(SCREENS['wave']!);
  expect([open(), S.route.points.length]).toEqual([['Wave'], 4]);
  await phone.walk(SCREENS['meteogram']!);
  expect([open(), phone.root.querySelector('.head h1')?.textContent]).toEqual([
    ['Meteogram'],
    expect.stringContaining('Elfer')
  ]);
  await phone.walk(SCREENS['on launch in 3D']!);
  expect(phone.root.querySelector('[data-act=stand]')?.getAttribute('aria-pressed')).toBe('true');
  await phone.walk(SCREENS['tow field']!);
  expect([S.site?.id, S.site?.flat]).toEqual(['aying', true]);
});
it('has round heights on every scale, in metres and in feet', async () => {
  const scales = async (): Promise<string[]> => {
    await phone.walk(['open:elfer', 'glide']);
    S.units = units;
    await phone.settle();
    const key = [...phone.root.querySelectorAll('.ruler u')].map(({ textContent }) => textContent);
    await phone.go(...SCREENS['wave']!);
    const lines = [...phone.root.querySelectorAll('.over svg text')].map(({ textContent }) => textContent);
    return [key.join(' ').trim(), lines.filter(words => /\d{4}|k$/.test(words)).join(' ')];
  };
  let { units } = S;
  expect(await scales()).toEqual(['1000 600 300 100', '2000 4000 6000']);
  units = { ...units, height: 'ft' };
  expect(await scales()).toEqual(['3000 2000 1000 300', '6k 12k 18k']);
});
it('selects an area only if areas can be saved', async () => {
  connect(sampleFeed({ gaps: true }));
  await phone.walk(['frame']);
  expect([S.pane, S.full]).toEqual([null, 'offline']);
  connect(phone.feed);
});
connect(watched);
/** The other sites that a tap opens. The sources are links without a place. */
const SITES = {
  'www.google.com': 'Google Maps',
  'www.windy.com': 'Windy',
  'www.meteoblue.com': 'Meteoblue',
  'www.paraglidingearth.com': 'ParaglidingEarth',
  'xctrack.org': 'XCTrack'
};
const linked = new Set<string>();
describe.each(Object.entries(SCREENS))('%s', (name, acts) => {
  it('has a name for every button and a command for every tap', async () => {
    expect(await phone.walk(acts)).toEqual([]);
    if (name === 'sources') return;
    for (const link of phone.root.querySelectorAll<HTMLAnchorElement>('a[href^="http"]'))
      linked.add(new URL(link.href).host);
  });
  it('shows missing data where no server supplies them', async () => {
    connect(sampleFeed({ gaps: true }));
    expect(await phone.walk(acts)).toEqual([]);
    connect(watched);
  });
});
it('uses every method of the feed', () => {
  /* `set` belongs to the sample; `retry` needs a failed request */
  expect(Object.keys(phone.feed).filter(door => !asked.has(door))).toEqual(['retry', 'set']);
});
it.each(landNames)('gives the status bar the colour of the map: %s', async theme => {
  await phone.walk([`theme:${theme}`]);
  await eventually(() => {
    expect(document.querySelector('meta')!.content).toBe(land[theme].back);
  });
});
it('names every site that gets a place on the privacy page', async () => {
  await phone.walk(['show:privacy']);
  const text = phone.root.querySelector('.words')!.textContent;
  expect(Object.values(SITES).filter(site => !text.includes(site))).toEqual([]);
  expect([...linked].filter(host => !(host in SITES))).toEqual([]);
  expect(linked.size).toBeGreaterThan(3);
});
