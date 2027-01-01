import { expect, it, vi } from 'vitest';
import { blank, LOADING, ready } from '@av/feed';
import { assessHour, launchHour, S } from '@av/state/testing';
import { updateLaunches } from '../src/map/launches.ts';
import { changed, open, use } from './app.ts';

it.each([LOADING, ready([], LOADING), blank('failed'), ready([], blank('failed'))])(
  'keeps pending airspace over a cached launch until it leaves the map (%j)',
  async pending => {
    await open('open:elfer');
    const spot = S.site!;
    const all = ready([spot]);
    const hour = launchHour(spot, S.t)!;
    const hours = ready(new Map([[spot.id, hour]]));
    const airspace = vi.fn(() => pending);
    use(changed({ launches: () => all, launchHours: () => hours, airspace }));
    S.site = null;
    S.pane = null;
    S.map.airspace = false;
    const [first] = updateLaunches(() => true);
    expect(first!.assessment.facts).toBeTruthy();
    airspace.mockClear();
    expect(updateLaunches(() => true)[0]).toBe(first);
    expect(airspace).toHaveBeenCalled();
    airspace.mockClear();
    assessHour(spot, hour);
    expect(airspace).toHaveBeenCalled();
    airspace.mockClear();
    updateLaunches(() => false);
    expect(airspace).not.toHaveBeenCalled();
  }
);
