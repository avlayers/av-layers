// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { xy, type Pos } from '@av/pilot';
import { land } from '@av/tokens';
import { createLand } from './maplibre.ts';

/** One name in every tile, and tiles that load at once, or come from memory without an event. */
const map = vi.hoisted(() => ({ centre: [0, 0] as readonly [number, number], arrives: (_source: string): void => {} }));
vi.mock('maplibre-gl', () => ({
  setWorkerUrl() {},
  Map: class {
    on(type: string, listener: (event: unknown) => void): void {
      if (type === 'data') map.arrives = sourceId => listener({ dataType: 'source', sourceId });
    }
    getSource = () => ({});
    jumpTo({ center }: { readonly center: readonly [number, number] }): void {
      map.centre = center;
    }
    redraw() {}
    querySourceFeatures = (_: string, { sourceLayer }: { readonly sourceLayer: string }) => {
      const [lon, lat] = map.centre;
      const properties = { class: 'town', name: `${lat.toFixed(1)} ${lon.toFixed(1)}` };
      return sourceLayer === 'place' ? [{ geometry: { type: 'Point', coordinates: map.centre }, properties }] : [];
    };
  }
}));

it('reads the names again in other tiles, also in those that it had before, and not in the same ones', () => {
  const ground = createLand({ look: land.stone, heights: '', workerUrl: '' });
  ground.resize(400, 400, 1);
  const namesAt = ([x, y]: Pos): readonly string[] => {
    ground.draw({ x, y, k: 1 }, { w: 400, h: 400, below: 0 });
    return ground.names().map(({ text }) => text);
  };
  const [HERE, THERE] = [xy(47.1, 11.3), xy(47.1, 13)];
  map.arrives('land');
  expect([namesAt(HERE), namesAt(THERE), namesAt(HERE)]).toEqual([['47.1 11.3'], ['47.1 13.0'], ['47.1 11.3']]);
  const known = ground.names();
  namesAt([HERE[0] + 1, HERE[1]]);
  map.arrives('heights');
  expect(ground.names()).toBe(known);
});
