/** The Wave page of a route: the cut, its signs, and what it says where the vertical wind is not known. */
import { expect, it } from 'vitest';
import { LOADING, mapReading, unserved, valueOf, type Feed } from '@av/feed';
import { latLon, pointName } from '@av/pilot';
import { S } from '@av/state/testing';
import { drawingText } from '@av/sky/svg';
import { waveThrough, windNear } from '../src/route/wave/cut.ts';
import { wavePicture as painted } from '../src/route/wave/picture.ts';
import { changed, fullFeed, open, textOf, use } from './app.ts';

const wavePicture = (...args: Parameters<typeof painted>): string => drawingText(painted(...args));

it('is a cut with its ends, its length, its start and the true winds', async () => {
  use(fullFeed);
  await open('route', 'route-load:stubai');
  S.t = 24 + 15;
  const wave = valueOf(waveThrough(S.route.points[0]!))!;
  const svg = wavePicture(wave, 360);
  const texts = [...svg.matchAll(/<text class="number"[^>]*>([^<]+)</g)].map(([, text]) => text);
  expect(texts).toEqual([pointName(wave.from), '26.0 km', pointName(wave.from + 180)]);
  const turned = [...svg.matchAll(/rotate\(([\d.-]+)\)[^>]*><path class="wind-arrow/g)].map(([, turn]) => Number(turn));
  expect(turned).toEqual([3000, 4000, 5000, 6000].map(z => expect.closeTo(windNear(wave.at, z)!.from + 180, 0)));
  const still = { ...wave, columns: wave.columns.map(column => ({ ...column, rise: column.rise.map(() => 0.05) })) };
  expect([svg, wavePicture(still, 360)].map(one => one.includes('No wave'))).toEqual([false, true]);
  /* back-flow near the ground is a rotor, whatever is known of the vertical wind */
  const back = still.columns.map((column, i) => (i === 4 ? { ...column, along: column.along.map(() => -2) } : column));
  const without = (gone: (i: number) => boolean): string =>
    wavePicture(
      { ...still, columns: back.map((one, i) => (gone(i) ? { ...one, rise: one.rise.map(() => null) } : one)) },
      360
    );
  const seen = (one: string): readonly boolean[] =>
    ['No wave', 'class="hatch"', 'Rotor'].map(sign => one.includes(sign));
  expect([without(() => false), without(i => i < 3), without(() => true)].map(seen)).toEqual([
    [true, false, true],
    [false, true, true],
    [false, true, true]
  ]);
  const [low, ...others] = still.columns[0]!.rise;
  const holed = { ...still, columns: [{ ...still.columns[0]!, rise: [null, ...others] }, ...still.columns.slice(1)] };
  expect([low, ...seen(wavePicture(holed, 360)).slice(0, 2)]).toEqual([0.05, false, true]);
});
it('names its model where the winds are from another one, and leaves these out', async () => {
  const winds = async (model: string): Promise<readonly unknown[]> => {
    const cut: Feed['cut'] = (...how) =>
      mapReading(fullFeed.cut(...how), ({ run, columns }) => ({ run: { ...run, model, name: 'Other' }, columns }));
    use(changed({ cut }, fullFeed));
    await open('route', 'route-load:stubai');
    const svg = wavePicture(valueOf(waveThrough(S.route.points[0]!))!, 360);
    return [svg.includes('wind-arrow'), /class="on-plate"[^>]*>Other</.test(svg)];
  };
  const own = valueOf(fullFeed.runs(latLon(S.route.points[0]!)))![0]!.model;
  expect([await winds(own), await winds('rrfs-other')]).toEqual([
    [true, false],
    [false, true]
  ]);
});
it('waits for its hour', async () => {
  const week: Feed['week'] = (...how) => mapReading(fullFeed.week(...how), days => ({ ...days, at: () => undefined }));
  use(changed({ week }, fullFeed));
  await open('route', 'route-load:stubai');
  expect(waveThrough(S.route.points[0]!)).toEqual(LOADING);
});
it('says that there is no data where no model has a vertical wind', async () => {
  use(changed({ cut: () => unserved('wave') }));
  await open('route', 'route-load:stubai', 'route-page:wave');
  expect(textOf('.wave-blank')).toBe('No wave data');
});
