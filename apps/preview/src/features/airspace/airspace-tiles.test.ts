import { afterEach, expect, it, vi } from 'vitest';
import { build, tiles } from '../../../../../scripts/airspace';

vi.mock('./airspace-release', () => ({ AIRSPACE_TAG: 'airspace-2026-12-20-1' }));

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it.each(['index', 'tile'])('rechecks a superseded %s before reporting Windgram airspace', async stale => {
  const zones = build([{
    record: {
      _id: 'p', name: 'P 7', country: 'FR', type: 3, icaoClass: 8,
      lowerLimit: { value: 0, unit: 1, referenceDatum: 0 }, upperLimit: { value: 3000, unit: 1, referenceDatum: 1 }
    },
    geometry: { type: 'Polygon', coordinates: [[[11.5, 47.3], [11.9, 47.3], [11.9, 47.6], [11.5, 47.6], [11.5, 47.3]]] }
  }]);
  const bytes = new Map(tiles(zones.areas, zones.labels)).get('68/44')!;
  const stored = { headers: { 'x-av-device': '1' } };
  let online = false;
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('.json')) return !online && stale === 'index' ? Response.json([], stored) : Response.json([68 * 128 + 44]);
    return new Response(bytes.slice().buffer, online ? {} : stored);
  });
  const { airspaceAt, nearbyAirspaceDistanceM } = await import('./airspace-query');
  await expect(airspaceAt(47.45, 11.7)).rejects.toThrow();
  expect(await nearbyAirspaceDistanceM(47.45, 11.7)).toBeUndefined();
  online = true;
  expect(await airspaceAt(47.45, 11.7)).toMatchObject([{ kind: 'nogo', name: 'P 7' }]);
  expect(await nearbyAirspaceDistanceM(47.45, 11.7)).toBe(0);
});
