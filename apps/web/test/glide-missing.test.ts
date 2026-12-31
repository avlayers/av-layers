/** A glide without a wind forecast draws no range and hides wind-dependent numbers until still air is chosen. */
import { expect, it, vi } from 'vitest';
import { UNKNOWN } from '@av/air';
import { blank, LOADING, ready, type Feed } from '@av/feed';
import { kmh } from '@av/pilot';
import { S } from '@av/state';
import { glideNow } from '@av/state/glide';
import { reachPaint } from '../src/glide/reach/index.ts';
import { moveWing, ride } from '../src/glide/wing.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { glideShot } from '../src/share/shot/glide.ts';
import { changed, find, go, has, open, settle, textOf, use } from './app.ts';
import { finger } from './hand.ts';
import { inkOn } from './pens.ts';
import { calmWeek } from './weather.ts';

/** A goal that a glide from Elfer reaches. */
const GOAL = 'tap:195912,129480';

it.each(['elfer', 'glide-goal'])('holds the forecast while dragging %s, then requests the new path', async id => {
  const along = vi.fn<Feed['along']>(() => blank('outside'));
  use(changed({ along }));
  await open('open:elfer', 'glide', GOAL);
  const path = () => [S.glide.from!.at, S.glide.goal!];
  const before = path();
  expect(along.mock.calls.at(-1)?.[0]).toEqual(before);
  along.mockClear();
  const hand = finger(find(`[data-id="${id}"]`))
    .down(100, 100)
    .to(120, 110);
  await settle();
  hand.to(140, 115);
  await settle();
  const moved = id === 'elfer' ? 0 : 1;
  expect(path()[moved]).not.toEqual(before[moved]);
  expect(path()[1 - moved]).toEqual(before[1 - moved]);
  expect(along).not.toHaveBeenCalled();
  hand.up();
  await settle();
  expect(along.mock.calls.at(-1)?.[0]).toEqual(path());
});

it('draws no range and hides wind-dependent numbers without a wind forecast, until still air is chosen', async () => {
  const view = () => [
    inkOn(mapStage()!.sheet('lines').canvas).length > 0,
    reachPaint() !== null,
    textOf('.head .numbers small'),
    textOf('[data-hold="Ground speed"]'),
    find('.ratios').getAttribute('aria-label'),
    has('.glide-picture .flight-line'),
    has('.glide-picture .arrival-line'),
    find('.glide-picture > svg').getAttribute('aria-label'),
    /arrival/.test(glideShot()!.text),
    /arrival-line|flight-line/.test(glideShot()!.svg)
  ];
  const known = [
    true,
    true,
    expect.stringMatching(/^\d+′$/),
    expect.stringMatching(/^\d+ km\/h$/),
    expect.stringMatching(/achievable \d+\.\d$/),
    true,
    true,
    expect.stringMatching(/^Glide profile: arrival /),
    true,
    true
  ];
  const wind = calmWeek({ from: 270, speed: 25, gust: kmh(25) });
  use(wind);
  await open('open:elfer', 'glide', GOAL);
  expect(view()).toEqual(known);
  /* fallback to wind over the start keeps the range while area winds and along load */
  use(changed({ winds: () => LOADING, along: () => LOADING }, wind));
  await settle();
  expect(view().slice(0, 2)).toEqual([true, true]);
  for (const [name, missing] of [
    ['loading', LOADING],
    ['offline', blank('offline')],
    ['failed', blank('failed')]
  ] as const) {
    const door = () => missing;
    use(changed({ week: door, launchHours: door, winds: door, along: door }));
    await open('open:elfer', 'glide', GOAL);
    expect(view(), name).toEqual([
      false,
      false,
      '–',
      '–',
      expect.stringMatching(/achievable –$/),
      false,
      false,
      'Glide profile',
      false,
      false
    ]);
    S.folded = true;
    S.glide.along = 500;
    await settle();
    expect([textOf('.head .numbers small'), has('.glide-picture .wing-over .height-line')], `${name} folded`).toEqual([
      '–',
      false
    ]);
    S.folded = false;
    S.glide.along = null;
    await go('glide-wind');
    expect(view(), `${name} still`).toEqual(known);
  }
});

it('keeps the wing slider idle and disables wing playback without path wind', async () => {
  const door = () => blank('offline');
  use(changed({ week: door, launchHours: door, winds: door, along: door }));
  await open('open:elfer', 'glide', GOAL);
  expect(ride.length()).toBeNull();
  moveWing(500);
  expect(S.glide.along).toBeNull();
  await go('glide-wind');
  expect(ride.length()).toBeGreaterThan(0);
  moveWing(500);
  expect(S.glide.along).toBe(500);
});

it('shows unknown wind on the wind dial when start wind exists but path wind is missing', async () => {
  const wind = calmWeek({ from: 270, speed: 25, gust: kmh(25) });
  use(changed({ along: () => ready({ at: () => undefined }) }, wind));
  await open('open:elfer', 'glide', GOAL, 'glide-tune');
  expect(glideNow()).toMatchObject({ wind: expect.any(Number), line: { hasWind: false } });
  const button = find('[data-act="glide-wind"]');
  expect(button.getAttribute('aria-label')).toBe('No wind forecast. Tap: still air');
  expect(find('[data-act="glide-wind"] b').firstChild?.textContent).toBe(UNKNOWN);
});
