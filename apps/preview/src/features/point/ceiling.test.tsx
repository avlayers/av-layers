import { Window } from 'happy-dom';
import { expect, it } from 'vitest';
import { renderToString } from 'preact-render-to-string';
import type { PointCardValues } from '@av/client';
import { Ceiling } from './point-widgets';

it('subtracts the launch before rounding the ceiling', () => {
  const card = { liftMslM: 1025, liftAglM: 28, modelGroundM: 992 } as PointCardValues;
  const height = (reference: 'agl' | 'msl', units: 'metric' | 'imperial', launch?: number) =>
    renderToString(<Ceiling id="test-height" values={card} units={units} launch={launch} ground={997} reference={reference} select={() => {}} />);
  expect(height('agl', 'metric', 1025)).not.toContain('↑ Launch');
  const low = height('agl', 'metric', 1070);
  expect(low).toContain('−45 m');
  expect(low).toContain('↓ Launch');
  expect(height('msl', 'metric', 1070)).toContain('↓ MSL');
  expect(height('agl', 'metric')).toContain('28 m');
  expect(height('agl', 'imperial', 1070)).toContain('−148 ft');
});

it('compares MSL heights to launch or ground in a single unit, even without lift', () => {
  const win = new Window();
  const rows = (launch: number | undefined, ground: number | null, modelGroundM: number | null, imperial = false) => {
    const card = { modelGroundM, noLift: true } as PointCardValues;
    const host = win.document.body;
    host.innerHTML = renderToString(<Ceiling id="terrain" values={card} units={imperial ? 'imperial' : 'metric'}
      launch={launch} ground={ground} reference="msl" select={() => {}} />);
    return [...host.querySelectorAll('details.pop tr')].map(row => [...row.children].map(cell => cell.textContent));
  };
  try {
    expect(rows(940, 738.5, 514, true)).toEqual([
      ['Elevation (ft)', 'MSL', 'Δ Launch'],
      ['Launch', '3,084', '0'],
      ['Ground', '2,423', '−661'],
      ['Model ground', '1,686', '−1,398']
    ]);
    expect(rows(undefined, -5, 0)).toEqual([
      ['Elevation (m)', 'MSL', 'Δ Ground'],
      ['Ground', '−5', '0'],
      ['Model ground', '0', '+5']
    ]);
    expect(rows(0, 5, null)).toHaveLength(3);
    expect(rows(0, 4, 8)).toEqual([]);
    expect(rows(0, null, 8)).toEqual([]);
  } finally {
    void win.happyDOM.close();
  }
});
