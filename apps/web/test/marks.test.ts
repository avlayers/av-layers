/** The marks of the launches on the map, and the picker of what else is on it. */
import { expect, it } from 'vitest';
import { blank, LOADING, mapReading } from '@av/feed';
import { bareSpot } from '@av/pilot';
import { assessAll, assessHour } from '../src/core/assessment.ts';
import { S } from '../src/core/state.ts';
import { changed, feed, find, findAll, go, open, settle, textOf, textsOf, use } from './app.ts';

it('of launches are signs, except for the chosen one, which has its name and its value', async () => {
  const labels = (): readonly (string | null)[] =>
    textsOf('.mark-pin[data-mark^="pin:"], .mark-pin[data-mark^="open:"]');
  const chosen = (): string => textOf('.mark-pin[data-bars], .mark-pin[aria-current]')!;
  await open('layer:top');
  expect(labels().filter(text => text)).toEqual([chosen()]);
  expect(chosen()).toMatch(/^Seegrube\d{4} m$/);
  await go('open:elfer');
  expect(chosen()).toMatch(/^Elfer\d{4} m$/);
  /* the cloud base is above the sea in both modes */
  await go('above', 'layer:base');
  expect(chosen()).toMatch(/^Elfer\d{4} m MSL$/);
  S.map.numbers = true;
  await settle();
  expect(labels().filter(text => /^\d{4}$/.test(text ?? '')).length).toBeGreaterThan(5);
});
it('keeps the rows of the layer picker in place, whatever is on the map', async () => {
  const options = (): readonly string[] =>
    [...document.querySelectorAll('.layers .layer-options button')].map(
      button => `${button.textContent}${(button as HTMLButtonElement).disabled ? ' off' : ''}`
    );
  await open('layers');
  S.map.wind = true;
  await settle();
  const all = options();
  await go('over:wind');
  expect([all.slice(0, 2), options().slice(0, 2)]).toEqual([
    ['Trails', 'Barbs'],
    ['Trails off', 'Barbs off']
  ]);
  await go('layer:call');
  expect(options().slice(2, 4)).toEqual(['Values off', 'Min/max off']);
  expect(options().length).toBe(all.length);
});
it('gives the ring back to the launch of the pilot when it is on the map again, and a small pan moves no ring', async () => {
  await open('open:elfer', 'close');
  const { x } = S.map;
  const ringAt = async (east: number): Promise<string | null> => {
    S.map.x = x + east;
    await settle();
    return document.querySelector('.mark-pin[data-bars]')?.getAttribute('data-id') ?? null;
  };
  const away = await ringAt(6000);
  expect([away === 'elfer', await ringAt(6040), await ringAt(0)]).toEqual([false, away, 'elfer']);
});

it('keeps a named launch waiting for its height while its neighbors get verdicts', async () => {
  const mark = () => find('.mark-pin[data-id=elfer]').getAttribute('aria-label')?.split(', ')[1];
  const withoutHeight = (state: 'pending' | 'lost' | 'closed', alone = false) =>
    changed({
      launches: view =>
        mapReading(feed.launches(view), spots =>
          spots
            .filter(spot => spot.id === 'elfer' || (!alone && spot.id === 'seegrube'))
            .map(spot => (spot.id === 'elfer' ? bareSpot({ ...spot, alt: 0, closed: state === 'closed' }) : spot))
        ),
      launchHours: (...args) =>
        mapReading(feed.launchHours(...args), hours => {
          const known = new Map(alone ? [] : hours);
          if (state === 'lost') known.set('elfer', null);
          else known.delete('elfer');
          return known;
        })
    });
  use(withoutHeight('pending'));
  await open('layer:top');
  expect(mark()).toBe('Loading');
  expect(findAll('.mark-pin .mark[data-verdict=ok]').length).toBeGreaterThan(0);
  await settle();
  expect(mark()).toBe('Loading');
  use(feed);
  await settle();
  expect(mark()).toBe('In limits');
  for (const [state, verdict] of [
    ['pending', 'Loading'],
    ['lost', 'No launch data'],
    ['closed', 'No-go']
  ] as const) {
    use(withoutHeight(state, true));
    await settle();
    expect(mark()).toBe(verdict);
  }
});

it('keeps a saved launch without terrain unavailable during a weather refresh', async () => {
  use(changed({ spot: () => blank('failed'), hoursAt: () => LOADING }));
  await open();
  const spot = bareSpot({ id: 'saved', lat: 47.1, lon: 11.32, name: 'Saved', area: '', kind: 'launch' });
  const [saved] = assessAll([spot]);
  expect(saved!.call.reason).toBe('start-unchecked');
  expect(assessHour(spot, undefined).call.reason).toBe('start-unchecked');
});
