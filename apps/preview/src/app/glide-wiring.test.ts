import { expect, it } from 'vitest';
import { decodeRoute, encodeRoute, MAX_TURNPOINTS } from '../features/route/route-model';
import { glideRoute } from './glide-wiring';

it('hands off the endpoints and bends to Route across the dateline within its point budget', () => {
  const flight = { distance: 4000, loss: 500, arrival: 100 };
  const sample = (lon: number, lat: number) => ({ xy: [lon, lat], ground: 0, altitude: 100, distance: 0 });
  const path = [sample(179.98, 0), sample(179.99, 0), sample(180, 0), sample(180.01, 0.01)];
  const mapped = decodeRoute(encodeRoute(glideRoute({ ...flight, path })));
  expect(mapped).toEqual([{ lon: 179.98, lat: 0 }, { lon: -180, lat: 0 }, { lon: -179.99, lat: 0.01 }]);
  const zigzag = Array.from({ length: 80 }, (_, i) => sample(i * 0.001, i % 2 * 0.002));
  expect(glideRoute({ ...flight, path: zigzag }).length).toBeLessThanOrEqual(MAX_TURNPOINTS);
});
