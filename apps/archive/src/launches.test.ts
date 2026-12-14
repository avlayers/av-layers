import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadLaunchCoordinates } from './launches.js';

describe('named launch coordinate list loader', () => {
  it('loads all 14,627 named pins from apps/preview/public/sites/*/index.json with isolated pge/osm license tables', async () => {
    const sitesRoot = resolve(import.meta.dirname, '../../preview/public/sites');
    const dirs = await readdir(sitesRoot);
    expect(dirs.length).toBeGreaterThan(0);
    const indexBytes = await readFile(join(sitesRoot, dirs[0]!, 'index.json'), 'utf8');
    const compiled = loadLaunchCoordinates(JSON.parse(indexBytes));

    expect(compiled.bySource.pge).toHaveLength(11_133);
    expect(compiled.bySource.osm).toHaveLength(3_494);
    expect(compiled.totalPins).toBe(14_627);
    expect(compiled.uniqueCoordinates.length).toBeGreaterThan(10_000);
    expect(compiled.uniqueCoordinates.length).toBeLessThanOrEqual(compiled.totalPins);

    // License isolation: pge and osm carry distinct sourceLicense tags and never bleed across tables.
    expect(compiled.bySource.pge.every(p => p.source === 'pge' && p.sourceLicense === 'paraglidingearth')).toBe(true);
    expect(compiled.bySource.osm.every(p => p.source === 'osm' && p.sourceLicense === 'ODbL-1.0')).toBe(true);

    // Unknown altitude sentinel 0 in index.json decodes to null, not 0m sea level.
    expect(compiled.bySource.pge.some(p => p.altitudeM === null)).toBe(true);
    expect(compiled.bySource.pge.some(p => p.altitudeM === 0)).toBe(false);
    expect(compiled.bySource.osm.some(p => p.altitudeM === null)).toBe(true);
    expect(compiled.bySource.osm.some(p => p.altitudeM === 0)).toBe(false);

    // Unique coordinates are sorted by 64-bit Morton spatialCellId.
    for (let i = 1; i < compiled.uniqueCoordinates.length; i++) {
      expect(compiled.uniqueCoordinates[i - 1]!.spatialCellId <= compiled.uniqueCoordinates[i]!.spatialCellId).toBe(true);
    }
  });

  it('rejects mismatched columnar array lengths', () => {
    expect(() => loadLaunchCoordinates({
      regions: [],
      pge: { name: ['A', 'B'], lat: [100], lon: [100, 200], rg: [0, 0], alt: [100, 200] },
      osm: { name: [], lat: [], lon: [], rg: [], alt: [] }
    })).toThrow('Columnar launch table length mismatch');
  });
});
