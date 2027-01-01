/** The marks of the launches on the map, and the picker of what else is on it. */
import { expect, it } from 'vitest';
import { Room } from '@av/map';
import { blank, LOADING, mapReading, ready, valueOf } from '@av/feed';
import { bareSpot, latLon, NO_CALL, type Spot } from '@av/pilot';
import type { Hour } from '@av/air';
import { assessAll, assessHour, chosen as chosenModel, clockNow, S } from '@av/state/testing';
import { drawn } from '@av/tokens';
import { recordingCanvas } from '../../../packages/map/test/canvas.ts';
import { launchesInView } from '../src/map/launches.ts';
import { drawSmallLaunches, type LaunchMark } from '../src/map/launchmarks.ts';
import { mapStage } from '../src/map/stage.ts';
import { spotById } from '../src/places/known.ts';
import {
  changed,
  DESKTOP,
  feed,
  find,
  findAll,
  fullFeed,
  go,
  NOON,
  open,
  resize,
  settle,
  tap,
  textOf,
  textsOf,
  use
} from './app.ts';
import { inkOn } from './pens.ts';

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
it('keeps launch signs small, smallest on a wide map, and the chosen one larger', async () => {
  const widths = (which: string): readonly string[] => [
    ...new Set(findAll(`.mark-pin[data-form]${which} svg.mark`).map(sign => sign.getAttribute('width')!))
  ];
  await open();
  S.map.k = 0.4;
  await settle();
  expect(widths('[data-form="dot"]')).toEqual(['14']);
  S.map.k = 1.5;
  await settle();
  expect(widths('[data-form="full"]:not([data-bars])')).toEqual(['18']);
  expect(widths('[data-bars]')).toEqual(['24']);
  await go('open:elfer');
  expect(widths('[aria-current]')).toEqual(['24']);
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
  expect([all.slice(0, 3), options().slice(0, 3)]).toEqual([
    ['Trails', 'Barbs', 'Speeds off'],
    ['Trails off', 'Barbs off', 'Speeds off']
  ]);
  await go('layer:call');
  expect(options().slice(3, 5)).toEqual(['Values off', 'Min/max off']);
  expect(options().length).toBe(all.length);
});
it('remembers speeds with barbs and keeps the layer values separate', async () => {
  const speeds = '[data-act="drawn:speeds"]';
  const button = () => find<HTMLButtonElement>(speeds);
  await open('layers', 'over:wind', 'drawn:marks');
  expect(button().getAttribute('aria-pressed')).toBe('false');
  await tap(speeds);
  expect(S.map).toMatchObject({ flow: true, marks: true, speeds: true, numbers: false });
  await go('drawn:marks');
  expect([button().disabled, button().getAttribute('aria-pressed')]).toEqual([true, 'false']);
  await go('drawn:flow', 'unit:wind,mph');
  expect([button().disabled, button().getAttribute('aria-pressed')]).toEqual([false, 'true']);
  expect(button().getAttribute('aria-label')).toContain('mph');
  await go('over:wind');
  expect(button().disabled).toBe(true);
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

it('shows every launch without room as a small sign on the canvas, differing by shape as well as hue', async () => {
  resize(DESKTOP);
  await open();
  const base = spotById('elfer')!;
  const ms = clockNow().ms(NOON);
  const sample = valueOf(feed.week(base, chosenModel(), ms))!.at(ms)!;
  const goHour: Hour = sample;
  const noGoHour: Hour = { ...sample, u: 30, v: 0, gust: 35, rain: 10 };
  const crowd = (count: number, cols: number, step: number) => {
    const spots: Spot[] = [];
    const hours = new Map<string, Hour>();
    const rows = Math.ceil(count / cols);
    for (let i = 0; i < count; i++) {
      const at = [
        S.map.x + ((i % cols) - cols / 2) * step,
        S.map.y + (Math.floor(i / cols) - rows / 2) * step
      ] as const;
      const { lat, lon } = latLon(at);
      const id = `l-${i}`;
      spots.push({ ...base, id, name: `Launch ${i}`, lat, lon, at });
      hours.set(id, i % 2 === 0 ? goHour : noGoHour);
    }
    return { spots, hours };
  };
  const showCrowd = async (count: number, cols: number, step: number) => {
    const { spots, hours } = crowd(count, cols, step);
    use(
      changed(
        {
          launches: () => ready(spots),
          launchHours: () => ready(hours),
          airspace: () => ready([]),
          week: () => LOADING
        },
        fullFeed
      )
    );
    await settle();
  };
  const launchButtons = () => findAll('.mark-pin[data-mark^="pin:"]');
  const smallSigns = () =>
    inkOn(mapStage()!.sheet('top').canvas).filter(
      ink => ink.color === drawn.verdict.ok || ink.color === drawn.verdict.no
    );

  /* 100 tightly packed launches, half no-go: not all fit as buttons, every one leaves a sign */
  await showCrowd(100, 10, 5);
  expect(launchesInView()).toHaveLength(100);
  expect(launchesInView().filter(({ assessment }) => assessment.call.verdict === 'ok')).toHaveLength(50);
  expect(launchesInView().filter(({ assessment }) => assessment.call.verdict === 'no')).toHaveLength(50);
  expect(launchButtons().length).toBeLessThan(100);
  expect(launchButtons().length + smallSigns().length).toBe(100);
  const okSigns = smallSigns().filter(ink => ink.color === drawn.verdict.ok);
  const noSigns = smallSigns().filter(ink => ink.color === drawn.verdict.no);
  expect([okSigns.length > 0, noSigns.length > 0]).toEqual([true, true]);
  /* circle (arc: 1 point) vs rounded square (roundRect: 2 points) */
  expect([...new Set(okSigns.map(ink => ink.points.length))]).toEqual([1]);
  expect([...new Set(noSigns.map(ink => ink.points.length))]).toEqual([2]);

  /* 300 launches in view: DOM buttons stay capped at 260, rest are small canvas signs */
  S.map.k = 0.5;
  await showCrowd(300, 25, 36);
  expect(launchesInView()).toHaveLength(300);
  expect(launchButtons().length).toBeLessThanOrEqual(260);
  expect(launchButtons().length + smallSigns().length).toBe(300);
});

it('draws small signs in ascending safety order, with outer halos for soft/unknown marks and cell deduplication', () => {
  const spot = bareSpot({ id: 's', lat: 47.1, lon: 11.3, name: 'S', area: '', kind: 'launch' });
  const mark = (
    id: string,
    x: number,
    y: number,
    verdict: 'ok' | 'care' | 'no' | 'unknown',
    soft = false
  ): LaunchMark => ({
    spot: { ...spot, id },
    call: { ...NO_CALL, verdict, soft },
    placed: { id, x, y, form: 'small', label: null },
    value: null,
    note: null,
    spoken: '',
    ring: null
  });
  const { c, ink } = recordingCanvas();
  /* Distinct cells in reverse safety order: no, care, ok, unknown */
  const room = new Room();
  drawSmallLaunches(
    c,
    [mark('no', 10, 10, 'no'), mark('care', 30, 10, 'care'), mark('ok', 50, 10, 'ok'), mark('unk', 70, 10, 'unknown')],
    room
  );
  expect(room.fits([9, 9, 11, 11])).toBe(false);
  const verdicts = ink.filter(entry => entry.color !== drawn.halo);
  expect(verdicts.map(entry => [entry.color, entry.kind, entry.points.length])).toEqual([
    [drawn.verdict.unknown, 'stroke', 1],
    [drawn.verdict.ok, 'fill', 1],
    [drawn.verdict.care, 'fill', 3],
    [drawn.verdict.no, 'fill', 2]
  ]);

  /* Soft mark gets a wide outer halo stroke before its white fill and coloured rim */
  ink.length = 0;
  drawSmallLaunches(c, [mark('soft-no', 10, 10, 'no', true)]);
  expect(ink.map(({ kind, color, width }) => [kind, color, width])).toEqual([
    ['stroke', drawn.halo, 3.2],
    ['fill', drawn.halo, 3.2],
    ['stroke', drawn.verdict.no, 1.6]
  ]);

  /* Overlapping marks in the same 5px cell collapse to the highest-safety verdict */
  ink.length = 0;
  drawSmallLaunches(c, [mark('a', 11, 11, 'ok'), mark('b', 12, 12, 'unknown'), mark('c', 13, 13, 'no')]);
  const winners = ink.filter(entry => entry.color !== drawn.halo);
  expect(winners.map(entry => entry.color)).toEqual([drawn.verdict.no]);
});
