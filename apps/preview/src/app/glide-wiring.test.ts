import { expect, it, vi } from 'vitest';
import { createRouteWiring } from './route-wiring';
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

it('drops a handoff if Glide closes or its flight changes during the planner download', async () => {
  const restore = vi.fn(), writeUrl = vi.fn();
  const wiring = createRouteWiring({ aborted: () => false } as never, { writeUrl }, {
    load: async () => ({ createRouteSession: () => ({ restore }) as never }),
    root: {} as HTMLElement, hint: vi.fn(), snap: vi.fn(), launch: vi.fn(),
    selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn()
  });
  let flight = 1;
  wiring.restore('first', true, {}, () => flight === 1);
  flight++;
  wiring.restore('second', true, {}, () => flight === 2);
  await vi.waitFor(() => expect(restore).toHaveBeenCalledOnce());
  expect(restore).toHaveBeenCalledWith('second', true, {});
  expect(writeUrl).toHaveBeenCalledExactlyOnceWith('push');
});
