import { expect, it, vi } from 'vitest';
import type { CustomLayerInterface } from 'maplibre-gl';
import { metresPerPixel, worldY } from '../map/mercator';
import { WindTerrain } from './wind-terrain';

function setup() {
  const texture = { handle: {}, destroy: vi.fn() }, createTexture = vi.fn(() => texture);
  const map = {
    on: vi.fn(), off: vi.fn(), addLayer: vi.fn(), getLayer: () => true, removeLayer: vi.fn(), triggerRepaint: vi.fn(),
    getTerrain: () => ({ source: 'mesh', exaggeration: 1.25 }),
    getBounds: () => ({ getWest: () => 179, getEast: () => 181, getSouth: () => -30, getNorth: () => -28 }),
    getCenter: () => ({ lat: -29 })
  };
  const fail = vi.fn();
  const ground = new WindTerrain(map as never, fail);
  const layer: CustomLayerInterface = map.addLayer.mock.calls[0]![0];
  const emit = (name: string, sourceId?: string) => map.on.mock.calls.find(([type]) => type === name)![1]({ sourceId });
  const renderTerrainHeightMap = vi.fn();
  const draw = (supported = true) => layer.prerender!({ getExtension: () => supported } as never, { renderTerrainHeightMap } as never);
  Object.assign(ground, { state: {} });
  const initialize = () => ground.initializeState({ device: { createTexture } } as never);
  return { ground, map, fail, texture, createTexture, initialize, draw, emit, renderTerrainHeightMap };
}

it('renders one shared south-origin mesh with wrapped coverage only when dirty', () => {
  const { ground, initialize, map, texture, createTexture, draw, emit, renderTerrainHeightMap, fail } = setup();
  draw();
  expect(renderTerrainHeightMap).not.toHaveBeenCalled();
  initialize();
  expect(createTexture).toHaveBeenCalledWith(expect.objectContaining({ format: 'rgba16float', width: 256, height: 256, mipLevels: 1 }));
  draw();
  expect(renderTerrainHeightMap).toHaveBeenCalledWith({
    texture: texture.handle, width: 256, height: 256,
    bounds: [359 / 360, worldY(-28, 1), 361 / 360, worldY(-30, 1)]
  });
  expect(ground.uniforms.bounds.slice(0, 2)).toEqual([359 / 360 * 512, 512 - worldY(-30, 512)]);
  expect(ground.uniforms.units).toBe(1 / metresPerPixel(-29, 0));
  emit('sourcedata', 'hillshade');
  draw(); draw();
  expect(renderTerrainHeightMap).toHaveBeenCalledTimes(1);
  emit('sourcedata', 'mesh'); emit('sourcedata', 'mesh');
  draw(); draw();
  emit('move'); emit('resize');
  draw(); draw();
  expect(renderTerrainHeightMap).toHaveBeenCalledTimes(3);
  expect(createTexture).toHaveBeenCalledOnce();
  expect(fail).not.toHaveBeenCalled();
  emit('move');
  ground.destroy();
  draw();
  expect(renderTerrainHeightMap).toHaveBeenCalledTimes(3);
  expect(map.off.mock.calls).toEqual(map.on.mock.calls);
  expect(map.removeLayer).toHaveBeenCalledOnce();
  expect(ground.uniforms.units).toBe(0);
  expect(texture.destroy).not.toHaveBeenCalled();
  ground.finalizeState({} as never);
  expect(texture.destroy).toHaveBeenCalledOnce();
});

it('reports unsupported and failed height passes without retrying every draw', () => {
  const { initialize, draw, emit, renderTerrainHeightMap, fail } = setup();
  initialize();
  draw(false); draw(false);
  expect(fail).toHaveBeenCalledOnce();
  expect(renderTerrainHeightMap).not.toHaveBeenCalled();
  emit('move');
  renderTerrainHeightMap.mockImplementation(() => { throw new Error('unavailable'); });
  draw(); draw();
  expect(fail).toHaveBeenCalledTimes(2);
});
