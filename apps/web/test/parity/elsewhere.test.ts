/** Links to other forecasts have the form of those in v1. */
import { expect, it } from 'vitest';
import type { Spot } from '@av/pilot';
import { meteoblueLink, windyLink, type ElsewhereView } from '../../../preview/src/features/point/elsewhere';
import { meteoblue, windy } from '../../src/places/elsewhere.ts';

const NOW = Date.UTC(2026, 7, 13, 8);
const HOUR = Date.UTC(2026, 7, 13, 12);
const place = { lat: 47.0986, lon: 11.3243, nowMs: NOW };
/** v1 with the wind at the height of a launch. */
const view = (alt: number, more: Partial<ElsewhereView> = {}): ElsewhereView => ({
  ...{ ...place, zoom: 10, validMs: HOUR, model: 'icon-eu', layer: null, wind: alt, reference: 'msl' },
  ...{ groundM: 300, liftMslM: null, isobars: false },
  ...more
});
const spot = (alt: number, flat = false): Spot => ({ ...place, alt, flat }) as unknown as Spot;

it('opens Windy with the model, the hour and the wind at launch', () => {
  for (const alt of [600, 1200, 1790, 2600])
    expect(windy(spot(alt), 'icon-eu', HOUR, NOW)).toBe(windyLink(view(alt)).url);
  expect(windy(spot(600, true), 'gfs', HOUR, NOW)).toBe(windyLink(view(600, { model: 'gfs', wind: 'surface' })).url);
  /* a model that Windy does not have, and an hour that is over */
  const over = NOW - 2 * 3_600_000;
  expect(windy(spot(1200), 'rrfs', over, NOW)).toBe(windyLink(view(1200, { model: 'rrfs', validMs: over })).url);
});
it('opens Meteoblue with the wind at launch', () => {
  for (const alt of [1200, 1790, 2600, 3100]) expect(meteoblue(spot(alt))).toBe(meteoblueLink(view(alt)).url);
  expect(meteoblue(spot(600, true))).toBe(meteoblueLink(view(600, { wind: 'surface' })).url);
});
