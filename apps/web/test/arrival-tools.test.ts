/** Eligibility is independent of the live app and of which control issued the command. */
import { h, render } from 'preact';
import { expect, it } from 'vitest';
import { toolsFor, type Arrival } from '../src/route/arrival.ts';
import { PlaceTools } from '../src/route/Tools.tsx';

const at = [1, 2] as const;
const ready = { kind: 'ready', at, t: 13, z: 1200 } as const;
it.each([
  [ready, 700, true, 500],
  [ready, null, true, null],
  [{ ...ready, z: null }, 700, true, null],
  [{ kind: 'pending', at, t: null }, 700, false, null],
  [{ kind: 'stalled', at, t: null }, 700, false, null],
  [{ kind: 'unavailable', at, t: null }, 700, false, null]
] as const)('offers a forecast and glide only with their inputs %o', (place: Arrival, ground, canForecast, height) => {
  const { forecast, glide } = toolsFor(place, ground, Date.UTC(2026, 7, 13, 11));
  expect(forecast !== null).toBe(canForecast);
  expect(glide?.height ?? null).toBe(height);
  const root = document.createElement('div');
  render(h(PlaceTools, { canForecast: !!forecast, canGlide: !!glide, canDelete: true, canUndo: false }), root);
  const enabled = (id: string) => !root.querySelector<HTMLButtonElement>(`[data-act="${id}"]`)!.disabled;
  expect([enabled('route-here'), enabled('route-glide'), enabled('route-drop')]).toEqual([
    canForecast,
    height !== null,
    true
  ]);
  render(null, root);
});
