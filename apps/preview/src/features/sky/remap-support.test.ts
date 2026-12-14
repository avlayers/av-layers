import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { ApiClient, PinnedBuild } from '@av/client';
import type { SynopticField } from './synoptic-sampler';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function probeWithContext(getContext: () => unknown) {
  vi.resetModules();
  vi.stubGlobal('createImageBitmap', vi.fn());
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() { return getContext(); }
  });
  const { canRemapTiles } = await import('./remap-support');
  return canRemapTiles();
}

describe('canRemapTiles', () => {
  it('returns false when OffscreenCanvas getContext("2d") returns null', async () => {
    expect(await probeWithContext(() => null)).toBe(false);
  });

  it('returns false when OffscreenCanvas getContext("2d") throws', async () => {
    expect(await probeWithContext(() => { throw new Error('2d context blocked'); })).toBe(false);
  });

  it('returns true when OffscreenCanvas 2D context supports pixel read/write', async () => {
    expect(await probeWithContext(() => ({ getImageData() {}, putImageData() {} }))).toBe(true);
  });
});

describe('SkyComposite with failing OffscreenCanvas 2D context', () => {
  const cases = [
    ['returns null', () => null],
    ['throws', () => { throw new Error('2d context unavailable'); }]
  ] as const;

  for (const [label, getContext] of cases) {
    it(`reports clouds and rain unavailable while keeping isobars ready when getContext('2d') ${label}`, async () => {
      vi.resetModules();
      vi.stubGlobal('createImageBitmap', vi.fn());
      vi.stubGlobal('OffscreenCanvas', class {
        getContext() { return getContext(); }
      });

      const isoPainted: string[] = [];
      const cachedField = {
        id: 'b1:f0', buildId: 'b1', frame: 'f0',
        hasClouds: false, hasMslp: true, cloudsEvaluated: false, mslpEvaluated: true
      } as SynopticField;

      vi.doMock('./synoptic-sampler', async importActual => ({
        ...await importActual<object>(),
        SynopticSampler: class {
          findCached(_b: PinnedBuild, _f: string, _r: unknown, need: { needClouds: boolean; needMslp: boolean }) {
            return !need.needClouds && need.needMslp ? cachedField : null;
          }
          load() { throw new Error('unexpected network load'); }
          current = null;
          pauseWarming() {}
          warmHorizon() {}
          resetActive() {}
          dispose() {}
        }
      }));
      vi.doMock('./isobar-layer', () => ({
        IsobarLayerController: class {
          paint(field: SynopticField) { isoPainted.push(field.frame); }
          syncStyleAndVisibility() {}
          clear() {}
        }
      }));

      const { SkyComposite } = await import('./sky-composite');
      const { DEFAULT_THEME } = await import('../../themes/registry');
      const map = {
        addSource() {}, getStyle() {}, getLayer: () => undefined, getSource: () => undefined,
        on() {}, off() {}, isMoving: () => false,
        getBounds: () => ({ getWest: () => 40, getEast: () => 50, getSouth: () => 35, getNorth: () => 45 })
      } as unknown as MapLibreMap;
      const b1 = {
        manifest: { buildId: 'b1', layers: ['cloud-cover-total', 'mslp-hpa', 'precip-rate'], mapData: { sha256: 'a', bytes: 1 }, surfaces: [{ kind: 'native' }] },
        templates: {},
        expiresAtMs: Date.now() + 3_600_000
      } as unknown as PinnedBuild;

      const statuses: unknown[] = [];
      const sky = new SkyComposite(map, {} as ApiClient, {
        theme: DEFAULT_THEME,
        cloudsVisible: true,
        rainVisible: true,
        isobarsVisible: true,
        fields: { load: async () => 'unavailable', dispose() {} } as never,
        onStatus: status => statuses.push(status)
      });
      sky.select(b1, 'f0');

      expect(statuses.at(-1)).toEqual({ clouds: 'unavailable', isobars: 'ready', rain: 'unavailable' });
      expect(isoPainted).toEqual(['f0']);
      sky.destroy();
    });
  }
});
