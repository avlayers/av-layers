import { dataIdentity, encodeJson, TERRAIN_PACKING, TERRAIN_SOURCE, type TerrainAsset, type TerrainCatalog } from '../apps/batch/src/terrain/contract.js';
import { sha256 } from '../apps/batch/src/local-file.js';
import type { MemoryStorage } from './memory-storage.js';

export function terrainCatalogFixture(): TerrainCatalog {
  const catalog = {
    version: 1 as const, source: TERRAIN_SOURCE, packing: TERRAIN_PACKING,
    inventorySha256: 'a'.repeat(64), dataId: '',
    tiles: [{ id: 'Copernicus_DSM_COG_30_N00_00_E000_00_DEM', south: 0, west: 0,
      asset: { key: 'terrain/assets/tile.tif', bytes: 1, sha256: 'b'.repeat(64) },
      sourceSha256: 'c'.repeat(64), nodata: -32767,
      geometry: { width: 2, height: 2, lon0: 0, lat0: 1, dx: 1, dy: -1 } }]
  };
  catalog.dataId = dataIdentity(catalog);
  return catalog;
}

export function seedTerrainCatalog(storage: MemoryStorage, catalog = terrainCatalogFixture()): TerrainAsset {
  const bytes = encodeJson(catalog), hash = sha256(bytes), key = `terrain/catalogs/${hash}.json`;
  storage.set(key, bytes);
  return { key, sha256: hash, bytes: bytes.byteLength };
}
