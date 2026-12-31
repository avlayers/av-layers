import { execFile as execFileCallback } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { useTempDirs } from '~tests/temp-dirs.js';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import { describe, expect, it, vi } from 'vitest';
import {
  archiveAssetName,
  buildAirspaceManifest,
  checkAirspaceReleases,
  fetchAirspaceReleases,
  manifestAssetName,
  parseAirspaceManifest,
  parseTileCount,
  runCli,
  selectAirspaceReleases,
  sha256Hex,
  type GitHubRelease,
  type ReleaseClient
} from './airspace-release.js';
import { TILE_EXTENT, TILE_FORMAT, TILE_ZOOM, tileKey } from '@av/contracts/airspace';

const execFile = promisify(execFileCallback);

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const temp = useTempDirs();

interface FixtureRelease {
  readonly tag: string;
  readonly publishedAt: string;
  readonly format: number;
  readonly date: string;
  readonly sourceRevision: string;
  readonly tileKeys: readonly number[];
  readonly equipmentTags?: readonly (5 | 6)[];
  readonly tileBytesOverride?: Uint8Array | null;
  readonly draft?: boolean;
  readonly omitManifest?: boolean;
  readonly overrideManifest?: string;
  readonly tamperArchive?: boolean;
}

const TILES_PER_AXIS = 2 ** TILE_ZOOM;

function encodeFixtureTile(key: number, equipmentTags: readonly (5 | 6)[]): Uint8Array {
  const x = Math.floor(key / TILES_PER_AXIS);
  const y = key % TILES_PER_AXIS;
  const lon = ((x + 0.5) / TILES_PER_AXIS) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / TILES_PER_AXIS))) * 180) / Math.PI;
  const ring = [
    [lon - 0.05, lat - 0.01],
    [lon + 0.05, lat - 0.01],
    [lon + 0.05, lat + 0.01],
    [lon - 0.05, lat + 0.01],
    [lon - 0.05, lat - 0.01]
  ];
  const features = [
    { type: 'Feature' as const, geometry: { type: 'Polygon' as const, coordinates: [ring] }, properties: { id: 'ctr-1', k: 'ctl' } },
    ...equipmentTags.map((e, i) => ({
      type: 'Feature' as const,
      geometry: { type: 'Polygon' as const, coordinates: [ring] },
      properties: { id: `eq-${e}-${i}`, k: 'radio', e }
    }))
  ];
  const index = new GeoJSONVT(
    { type: 'FeatureCollection', features } as unknown as GeoJSON.FeatureCollection,
    { maxZoom: TILE_ZOOM, indexMaxZoom: TILE_ZOOM, indexMaxPoints: 0, extent: TILE_EXTENT }
  );
  const area = index.getTile(TILE_ZOOM, x, y);
  if (!area?.features.length) throw new Error(`Fixture tile ${x}/${y} produced no features`);
  return fromGeojsonVt({ area }, { version: 2, extent: TILE_EXTENT });
}

async function buildFixtureClient(specs: readonly FixtureRelease[]): Promise<{
  readonly client: ReleaseClient;
  readonly downloaded: string[];
}> {
  const storeDir = await temp.dir();
  const releases: GitHubRelease[] = [];
  const assetsByKey = new Map<string, string>();
  const downloaded: string[] = [];

  for (const spec of specs) {
    const relDir = join(storeDir, spec.tag);
    const tilesDir = join(relDir, 'tiles');
    await mkdir(tilesDir, { recursive: true });
    await writeFile(join(tilesDir, 'tiles.json'), JSON.stringify(spec.tileKeys));
    if (spec.format >= 2) {
      const equipmentTags = spec.equipmentTags ?? [5, 6];
      for (const [index, key] of spec.tileKeys.entries()) {
        if (spec.tileBytesOverride === null) continue;
        const x = Math.floor(key / TILES_PER_AXIS);
        const y = key % TILES_PER_AXIS;
        await mkdir(join(tilesDir, String(TILE_ZOOM), String(x)), { recursive: true });
        const bytes = spec.tileBytesOverride ?? encodeFixtureTile(key, index === 0 ? equipmentTags : []);
        await writeFile(join(tilesDir, String(TILE_ZOOM), String(x), `${y}.pbf`), bytes);
      }
    } else {
      await mkdir(join(tilesDir, String(TILE_ZOOM), '64'), { recursive: true });
      await writeFile(join(tilesDir, String(TILE_ZOOM), '64', '45.pbf'), Buffer.from(`pbf-${spec.tag}`));
    }

    const archiveName = archiveAssetName(spec.format);
    const archivePath = join(relDir, archiveName);
    await execFile('tar', ['-czf', archivePath, '-C', relDir, 'tiles']);

    const archiveBytes = await readFile(archivePath);
    const manifestName = manifestAssetName(spec.format);
    const manifestPath = join(relDir, manifestName);
    const manifestJson = spec.overrideManifest ?? JSON.stringify(buildAirspaceManifest({
      archiveBytes,
      tileCount: Math.max(1, spec.tileKeys.length),
      format: spec.format,
      sourceRevision: spec.sourceRevision,
      date: spec.date
    }));

    if (spec.tamperArchive) {
      await writeFile(archivePath, Buffer.concat([archiveBytes, Buffer.from('tampered')]));
    }

    const assetNames: string[] = [archiveName, 'meta.tgz'];
    assetsByKey.set(`${spec.tag}/${archiveName}`, archivePath);
    if (!spec.omitManifest) {
      await writeFile(manifestPath, manifestJson);
      assetNames.push(manifestName);
      assetsByKey.set(`${spec.tag}/${manifestName}`, manifestPath);
    }

    releases.push({
      tag_name: spec.tag,
      draft: spec.draft ?? false,
      published_at: spec.draft ? null : spec.publishedAt,
      assets: assetNames.map(name => ({ name }))
    });
  }

  const client: ReleaseClient = {
    async listReleases() { return releases; },
    async downloadAsset(_repo, tag, assetName, outPath) {
      downloaded.push(`${tag}/${assetName}`);
      const source = assetsByKey.get(`${tag}/${assetName}`);
      if (!source) throw new Error(`Missing fixture asset ${tag}/${assetName}`);
      await writeFile(outPath, await readFile(source));
    },
    async extractArchive(archivePath, destDir) {
      await execFile('tar', ['-xzf', archivePath, '-C', destDir, '--strip-components=1']);
    }
  };

  return { client, downloaded };
}

describe('airspace release manifest', () => {
  it('builds and parses a valid release manifest', () => {
    const bytes = Buffer.from('sample-tiles-archive');
    const manifest = buildAirspaceManifest({
      archiveBytes: bytes,
      tileCount: 42,
      format: 1,
      sourceRevision: SHA_A,
      date: '2026-12-14'
    });
    expect(manifest).toEqual({
      format: 1,
      archive: 'tiles-v1.tgz',
      sha256: sha256Hex(bytes),
      sourceRevision: SHA_A,
      date: '2026-12-14',
      tileCount: 42
    });
    expect(parseAirspaceManifest(JSON.stringify(manifest), 1)).toEqual(manifest);
  });

  it('rejects format mismatch, archive mismatch, invalid dates, and empty tile counts', () => {
    const valid = buildAirspaceManifest({
      archiveBytes: Buffer.from('ok'),
      tileCount: 10,
      format: 1,
      sourceRevision: SHA_A,
      date: '2026-12-14'
    });
    expect(() => parseAirspaceManifest(JSON.stringify(valid), 2)).toThrow(/format v1 does not match expected format v2/);
    expect(() => parseAirspaceManifest(JSON.stringify({ ...valid, archive: 'tiles-v2.tgz' }), 1)).toThrow(/archive "tiles-v2\.tgz" does not match/);
    expect(() => parseAirspaceManifest(JSON.stringify({ ...valid, date: '2026-02-30' }), 1)).toThrow(/valid YYYY-MM-DD/);
    expect(() => parseTileCount('[]')).toThrow(/non-empty array/);
    expect(() => parseTileCount('[1, -2]')).toThrow(/invalid tile key/);
  });
});

describe('selectAirspaceReleases', () => {
  it('fails closed on an empty release list or when only drafts, branch builds, prereleases, or non-airspace releases exist', () => {
    expect(() => selectAirspaceReleases([], 1)).toThrow(/No published airspace release found for tile format v1/);
    const onlyDrafts: GitHubRelease[] = [
      { tag_name: 'airspace-2026-12-14-1', draft: true, published_at: null, assets: [{ name: 'tiles-v1.tgz' }, { name: 'manifest-v1.json' }] },
      { tag_name: 'airspace-branch-2026-12-14-2', draft: false, published_at: '2026-12-14T00:00:00Z', assets: [{ name: 'tiles-v1.tgz' }, { name: 'manifest-v1.json' }] },
      { tag_name: 'airspace-2026-12-14-3', draft: false, prerelease: true, published_at: '2026-12-14T00:00:00Z', assets: [{ name: 'tiles-v1.tgz' }, { name: 'manifest-v1.json' }] },
      { tag_name: 'airspace-2026-12-14-1/../pwn', draft: false, published_at: '2026-12-14T00:00:00Z', assets: [{ name: 'tiles-v1.tgz' }, { name: 'manifest-v1.json' }] },
      { tag_name: 'v1.0.0', draft: false, published_at: '2026-12-14T00:00:00Z', assets: [{ name: 'tiles-v1.tgz' }] }
    ];
    expect(() => selectAirspaceReleases(onlyDrafts, 1)).toThrow(/No published airspace release found for tile format v1/);
  });

  it('fails closed on a format bump when only older-format releases are published', () => {
    const v1Only: GitHubRelease[] = [
      { tag_name: 'airspace-2026-12-14-1', draft: false, published_at: '2026-12-14T00:00:00Z', assets: [{ name: 'tiles-v1.tgz' }, { name: 'manifest-v1.json' }] }
    ];
    expect(() => selectAirspaceReleases(v1Only, 2)).toThrow(/No published airspace release found for tile format v2 \(published formats: v1\)/);
    expect(() => selectAirspaceReleases(v1Only, undefined)).toThrow(/No published airspace release found for tile format v2 \(published formats: v1\)/);
  });

  it('requires v2 as primary while retaining v1 as secondary when format is omitted', () => {
    const v2AndV1: GitHubRelease[] = [
      { tag_name: 'airspace-2026-12-17-15', draft: false, published_at: '2026-12-17T05:00:00Z', assets: [{ name: 'tiles-v2.tgz' }, { name: 'manifest-v2.json' }] },
      { tag_name: 'airspace-2026-12-13-2', draft: false, published_at: '2026-12-13T05:00:00Z', assets: [{ name: 'tiles-v1.tgz' }, { name: 'manifest-v1.json' }] }
    ];
    expect(selectAirspaceReleases(v2AndV1, undefined).selected.map(r => r.tag_name)).toEqual([
      'airspace-2026-12-17-15',
      'airspace-2026-12-13-2'
    ]);

    const newerV1AndOlderV2: GitHubRelease[] = [
      { tag_name: 'airspace-2026-12-18-1', draft: false, published_at: '2026-12-18T05:00:00Z', assets: [{ name: 'tiles-v1.tgz' }, { name: 'manifest-v1.json' }] },
      { tag_name: 'airspace-2026-12-17-15', draft: false, published_at: '2026-12-17T05:00:00Z', assets: [{ name: 'tiles-v2.tgz' }, { name: 'manifest-v2.json' }] }
    ];
    expect(selectAirspaceReleases(newerV1AndOlderV2, undefined).selected.map(r => r.tag_name)).toEqual([
      'airspace-2026-12-17-15',
      'airspace-2026-12-18-1'
    ]);
  });

  it('skips a newest release missing its manifest and fails closed when none has one', () => {
    const missingManifest: GitHubRelease[] = [
      { tag_name: 'airspace-2026-12-14-2', draft: false, published_at: '2026-12-14T00:00:00Z', assets: [{ name: 'tiles-v1.tgz' }] },
      { tag_name: 'airspace-2026-12-07-1', draft: false, published_at: '2026-12-07T00:00:00Z', assets: [{ name: 'tiles-v1.tgz' }, { name: 'manifest-v1.json' }] }
    ];
    expect(selectAirspaceReleases(missingManifest, 1)).toEqual({ selected: [missingManifest[1]], skippedLegacy: ['airspace-2026-12-14-2'] });
    expect(() => selectAirspaceReleases(missingManifest.slice(0, 1), 1)).toThrow(/airspace-2026-12-14-2 is missing manifest-v1\.json/);
  });
});

describe('fetchAirspaceReleases', () => {
  it('verifies and stages the two newest releases while dropping older ones', async () => {
    const destRoot = await temp.dir();
    const { client } = await buildFixtureClient([
      { tag: 'airspace-2026-11-30-1', publishedAt: '2026-11-30T05:00:00Z', format: 1, date: '2026-11-30', sourceRevision: SHA_A, tileKeys: [1] },
      { tag: 'airspace-2026-12-07-2', publishedAt: '2026-12-07T05:00:00Z', format: 1, date: '2026-12-07', sourceRevision: SHA_A, tileKeys: [10, 20] },
      { tag: 'airspace-2026-12-14-3', publishedAt: '2026-12-14T05:00:00Z', format: 1, date: '2026-12-14', sourceRevision: SHA_B, tileKeys: [10, 20, 30] }
    ]);

    const result = await fetchAirspaceReleases({
      repo: 'avlayers/av-layers',
      destRoot,
      format: 1,
      nowMs: Date.parse('2026-12-15T00:00:00Z'),
      client
    });

    expect(result.primaryTag).toBe('airspace-2026-12-14-3');
    expect(result.stagedTags).toEqual(['airspace-2026-12-14-3', 'airspace-2026-12-07-2']);
    expect(result.redirectTags).toEqual(['airspace-2026-11-30-1']);
    expect(result.warnings).toEqual([]);
    expect(result.stale).toBe(false);
    expect(JSON.parse(await readFile(join(destRoot, 'airspace-2026-12-14-3', 'tiles.json'), 'utf8'))).toEqual([10, 20, 30]);
    expect(JSON.parse(await readFile(join(destRoot, 'airspace-2026-12-07-2', 'tiles.json'), 'utf8'))).toEqual([10, 20]);
    expect(existsSync(join(destRoot, 'airspace-2026-11-30-1'))).toBe(false);
  });

  it('excludes different-format, draft, and rejected releases from redirectTags and writes AV_AIRSPACE_REDIRECTS to GITHUB_ENV', async () => {
    const destRoot = await temp.dir();
    const envFile = join(await temp.dir(), 'github.env');
    await writeFile(envFile, '');
    const tile = tileKey(64, 45);
    const { client } = await buildFixtureClient([
      { tag: 'airspace-2026-12-10-1', publishedAt: '2026-12-10T05:00:00Z', format: 1, date: '2026-12-10', sourceRevision: SHA_A, tileKeys: [tile] },
      { tag: 'airspace-2026-12-17-1', publishedAt: '2026-12-17T05:00:00Z', format: 2, date: '2026-12-17', sourceRevision: SHA_A, tileKeys: [tile] },
      { tag: 'airspace-2026-12-24-1', publishedAt: '2026-12-24T05:00:00Z', format: 2, date: '2026-12-24', sourceRevision: SHA_A, tileKeys: [tile] },
      { tag: 'airspace-2026-12-31-1', publishedAt: '2026-12-31T05:00:00Z', format: 2, date: '2026-12-31', sourceRevision: SHA_B, tileKeys: [tile] },
      { tag: 'airspace-2027-01-07-1', publishedAt: '2027-01-07T05:00:00Z', format: 2, date: '2027-01-07', sourceRevision: SHA_B, tileKeys: [tile], draft: true }
    ]);

    const result = await fetchAirspaceReleases({
      repo: 'avlayers/av-layers',
      destRoot,
      nowMs: Date.parse('2027-01-02T00:00:00Z'),
      client
    });

    expect(result.primaryTag).toBe('airspace-2026-12-31-1');
    expect(result.stagedTags).toEqual(['airspace-2026-12-31-1', 'airspace-2026-12-24-1']);
    expect(result.redirectTags).toEqual(['airspace-2026-12-17-1']);

    vi.stubEnv('GITHUB_ENV', envFile);
    try {
      await runCli(['fetch', '--repo', 'avlayers/av-layers', '--dest', await temp.dir()], client);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(await readFile(envFile, 'utf8')).toBe('VITE_AIRSPACE=airspace-2026-12-31-1\nAV_AIRSPACE_REDIRECTS=airspace-2026-12-17-1\n');
  });

  it('fails closed on archive SHA-256 digest mismatch without staging partial files', async () => {
    const destRoot = await temp.dir();
    const { client } = await buildFixtureClient([
      { tag: 'airspace-2026-12-14-3', publishedAt: '2026-12-14T05:00:00Z', format: 1, date: '2026-12-14', sourceRevision: SHA_A, tileKeys: [1, 2], tamperArchive: true }
    ]);

    await expect(fetchAirspaceReleases({
      repo: 'avlayers/av-layers',
      destRoot,
      format: 1,
      nowMs: Date.parse('2026-12-15T00:00:00Z'),
      client
    })).rejects.toThrow(/digest mismatch/);

    expect(existsSync(join(destRoot, 'airspace-2026-12-14-3'))).toBe(false);
  });

  it('fails closed on format bump when manifest format differs from expected format', async () => {
    const destRoot = await temp.dir();
    const { client } = await buildFixtureClient([
      { tag: 'airspace-2026-12-07-1', publishedAt: '2026-12-07T05:00:00Z', format: 1, date: '2026-12-07', sourceRevision: SHA_A, tileKeys: [1] },
      {
        tag: 'airspace-2026-12-14-2',
        publishedAt: '2026-12-14T05:00:00Z',
        format: 2,
        date: '2026-12-14',
        sourceRevision: SHA_B,
        tileKeys: [1, 2],
        overrideManifest: JSON.stringify({
          format: 1,
          archive: 'tiles-v1.tgz',
          sha256: '0'.repeat(64),
          sourceRevision: SHA_B,
          date: '2026-12-14',
          tileCount: 2
        })
      }
    ]);

    await expect(fetchAirspaceReleases({
      repo: 'avlayers/av-layers',
      destRoot,
      format: 2,
      nowMs: Date.parse('2026-12-15T00:00:00Z'),
      client
    })).rejects.toThrow(/format v1 does not match expected format v2/);
  });

  it('selects only new-format releases after a format bump', async () => {
    const destRoot = await temp.dir();
    const { client } = await buildFixtureClient([
      { tag: 'airspace-2026-12-07-1', publishedAt: '2026-12-07T05:00:00Z', format: 1, date: '2026-12-07', sourceRevision: SHA_A, tileKeys: [1] },
      { tag: 'airspace-2026-12-14-2', publishedAt: '2026-12-14T05:00:00Z', format: 2, date: '2026-12-14', sourceRevision: SHA_B, tileKeys: [1, 2] }
    ]);

    const result = await fetchAirspaceReleases({
      repo: 'avlayers/av-layers',
      destRoot,
      format: 2,
      nowMs: Date.parse('2026-12-15T00:00:00Z'),
      client
    });

    expect(result.primaryTag).toBe('airspace-2026-12-14-2');
    expect(result.stagedTags).toEqual(['airspace-2026-12-14-2']);
    expect(existsSync(join(destRoot, 'airspace-2026-12-07-1'))).toBe(false);
    const mixed = await fetchAirspaceReleases({ repo: 'avlayers/av-layers', client, destRoot: await temp.dir() });
    expect(mixed.stagedTags).toEqual(['airspace-2026-12-14-2', 'airspace-2026-12-07-1']);
    expect(mixed.stagedTags.map(tag => mixed.manifests[tag]?.format)).toEqual([2, 1]);
  });

  it('fails closed when extracted tiles.json count disagrees with manifest.tileCount', async () => {
    const destRoot = await temp.dir();
    const { client } = await buildFixtureClient([
      { tag: 'airspace-2026-12-14-1', publishedAt: '2026-12-14T05:00:00Z', format: 1, date: '2026-12-14', sourceRevision: SHA_A, tileKeys: [1, 2, 3] }
    ]);
    // Wrap client to return a manifest whose tileCount disagrees with tiles.json while keeping sha256 valid.
    const wrapped: ReleaseClient = {
      ...client,
      async downloadAsset(repo, tag, assetName, outPath) {
        await client.downloadAsset(repo, tag, assetName, outPath);
        if (assetName === 'manifest-v1.json') {
          const manifest = JSON.parse(await readFile(outPath, 'utf8')) as Record<string, unknown>;
          manifest.tileCount = 99;
          await writeFile(outPath, JSON.stringify(manifest));
        }
      }
    };

    await expect(fetchAirspaceReleases({
      repo: 'avlayers/av-layers',
      destRoot,
      format: 1,
      nowMs: Date.parse('2026-12-15T00:00:00Z'),
      client: wrapped
    })).rejects.toThrow(/tile count mismatch/);
    expect(existsSync(join(destRoot, 'airspace-2026-12-14-1'))).toBe(false);
  });

  it('skips an unverified legacy second release while staging the verified newest release, and warns when stale', async () => {
    const destRoot = await temp.dir();
    const { client, downloaded } = await buildFixtureClient([
      { tag: 'airspace-2026-11-10-1', publishedAt: '2026-11-10T05:00:00Z', format: 1, date: '2026-11-10', sourceRevision: SHA_A, tileKeys: [1], omitManifest: true },
      { tag: 'airspace-2026-11-15-2', publishedAt: '2026-11-15T05:00:00Z', format: 1, date: '2026-11-15', sourceRevision: SHA_B, tileKeys: [1, 2] }
    ]);

    const result = await fetchAirspaceReleases({
      repo: 'avlayers/av-layers',
      destRoot,
      format: 1,
      nowMs: Date.parse('2026-12-14T00:00:00Z'),
      client
    });

    expect(result.primaryTag).toBe('airspace-2026-11-15-2');
    expect(result.stagedTags).toEqual(['airspace-2026-11-15-2']);
    expect(downloaded).not.toContain('airspace-2026-11-10-1/tiles-v1.tgz');
    expect(result.warnings).toEqual([
      'Skipping unverified airspace release airspace-2026-11-10-1 without manifest-v1.json',
      'Airspace airspace-2026-11-15-2 is 29 days old'
    ]);
    expect(result.stale).toBe(true);
  });

  it('passes equipment canary when primary v2 tiles expose e: 5 and e: 6 and fails closed when either is missing', async () => {
    const tile = tileKey(64, 45);
    const okDest = await temp.dir();
    const { client: okClient } = await buildFixtureClient([
      { tag: 'airspace-2026-12-13-2', publishedAt: '2026-12-13T05:00:00Z', format: 1, date: '2026-12-13', sourceRevision: SHA_A, tileKeys: [tile] },
      { tag: 'airspace-2026-12-17-15', publishedAt: '2026-12-17T05:00:00Z', format: 2, date: '2026-12-17', sourceRevision: SHA_B, tileKeys: [tile], equipmentTags: [5, 6] }
    ]);
    const ok = await fetchAirspaceReleases({
      repo: 'avlayers/av-layers',
      destRoot: okDest,
      nowMs: Date.parse('2026-12-17T12:00:00Z'),
      client: okClient
    });
    expect(ok.primaryTag).toBe('airspace-2026-12-17-15');
    expect(ok.stagedTags).toEqual(['airspace-2026-12-17-15', 'airspace-2026-12-13-2']);

    for (const [equipmentTags, expectedPattern] of [
      [[], /failed equipment canary: missing e: 5 \(TMZ\), e: 6 \(RMZ\)/],
      [[5], /failed equipment canary: missing e: 6 \(RMZ\)/],
      [[6], /failed equipment canary: missing e: 5 \(TMZ\)/]
    ] as const) {
      const badDest = await temp.dir();
      const { client: badClient } = await buildFixtureClient([
        { tag: 'airspace-2026-12-17-15', publishedAt: '2026-12-17T05:00:00Z', format: 2, date: '2026-12-17', sourceRevision: SHA_B, tileKeys: [tile], equipmentTags }
      ]);
      await expect(fetchAirspaceReleases({
        repo: 'avlayers/av-layers',
        destRoot: badDest,
        nowMs: Date.parse('2026-12-17T12:00:00Z'),
        client: badClient
      })).rejects.toThrow(expectedPattern);
      expect(existsSync(join(badDest, 'airspace-2026-12-17-15'))).toBe(false);
    }
  });

  it('fails closed without staging when a primary v2 tile is missing or corrupt', async () => {
    const tile = tileKey(64, 45);
    const missingDest = await temp.dir();
    const { client: missingClient } = await buildFixtureClient([
      { tag: 'airspace-2026-12-17-15', publishedAt: '2026-12-17T05:00:00Z', format: 2, date: '2026-12-17', sourceRevision: SHA_B, tileKeys: [tile], tileBytesOverride: null }
    ]);
    await expect(fetchAirspaceReleases({
      repo: 'avlayers/av-layers',
      destRoot: missingDest,
      nowMs: Date.parse('2026-12-17T12:00:00Z'),
      client: missingClient
    })).rejects.toThrow(/is missing tile 7\/64\/45\.pbf/);
    expect(existsSync(join(missingDest, 'airspace-2026-12-17-15'))).toBe(false);

    const corruptDest = await temp.dir();
    const { client: corruptClient } = await buildFixtureClient([
      { tag: 'airspace-2026-12-17-15', publishedAt: '2026-12-17T05:00:00Z', format: 2, date: '2026-12-17', sourceRevision: SHA_B, tileKeys: [tile], tileBytesOverride: Buffer.from([0xff, 0xff, 0xff, 0xff]) }
    ]);
    await expect(fetchAirspaceReleases({
      repo: 'avlayers/av-layers',
      destRoot: corruptDest,
      nowMs: Date.parse('2026-12-17T12:00:00Z'),
      client: corruptClient
    })).rejects.toThrow(/failed to decode tile 7\/64\/45\.pbf/);
    expect(existsSync(join(corruptDest, 'airspace-2026-12-17-15'))).toBe(false);
  });
});

describe('fetchAirspaceReleases fallback', () => {
  it('serves the previous release with a warning when the newest fails verification', async () => {
    const destRoot = await temp.dir();
    const { client } = await buildFixtureClient([
      { tag: 'airspace-2026-11-30-1', publishedAt: '2026-11-30T05:00:00Z', format: 1, date: '2026-11-30', sourceRevision: SHA_A, tileKeys: [1] },
      { tag: 'airspace-2026-12-07-2', publishedAt: '2026-12-07T05:00:00Z', format: 1, date: '2026-12-07', sourceRevision: SHA_A, tileKeys: [10, 20] },
      { tag: 'airspace-2026-12-14-3', publishedAt: '2026-12-14T05:00:00Z', format: 1, date: '2026-12-14', sourceRevision: SHA_B, tileKeys: [10, 20, 30], tamperArchive: true }
    ]);

    const result = await fetchAirspaceReleases({ repo: 'avlayers/av-layers', destRoot, format: 1, nowMs: Date.parse('2026-12-15T00:00:00Z'), client });

    expect(result.stagedTags).toEqual(['airspace-2026-12-07-2', 'airspace-2026-11-30-1']);
    expect(result.warnings).toEqual([expect.stringMatching(/^Skipping airspace release airspace-2026-12-14-3: .*digest mismatch/)]);
    expect(existsSync(join(destRoot, 'airspace-2026-12-14-3'))).toBe(false);
    expect(result.stale).toBe(true);
  });

  it('replaces a secondary that fails download with the next older release', async () => {
    const destRoot = await temp.dir();
    const { client } = await buildFixtureClient([
      { tag: 'airspace-2026-11-30-1', publishedAt: '2026-11-30T05:00:00Z', format: 1, date: '2026-11-30', sourceRevision: SHA_A, tileKeys: [1] },
      { tag: 'airspace-2026-12-07-2', publishedAt: '2026-12-07T05:00:00Z', format: 1, date: '2026-12-07', sourceRevision: SHA_A, tileKeys: [10, 20] },
      { tag: 'airspace-2026-12-14-3', publishedAt: '2026-12-14T05:00:00Z', format: 1, date: '2026-12-14', sourceRevision: SHA_B, tileKeys: [10, 20, 30] }
    ]);
    const flaky: ReleaseClient = {
      ...client,
      async downloadAsset(repo, tag, assetName, outPath) {
        if (tag === 'airspace-2026-12-07-2') throw new Error('HTTP 502');
        await client.downloadAsset(repo, tag, assetName, outPath);
      }
    };

    const result = await fetchAirspaceReleases({ repo: 'avlayers/av-layers', destRoot, format: 1, nowMs: Date.parse('2026-12-15T00:00:00Z'), client: flaky });

    expect(result.stagedTags).toEqual(['airspace-2026-12-14-3', 'airspace-2026-11-30-1']);
    expect(result.warnings).toEqual(['Skipping airspace release airspace-2026-12-07-2: HTTP 502']);
    expect(result.stale).toBe(false);
  });
});

describe('checkAirspaceReleases and check CLI', () => {
  it('passes without downloading assets when a published non-draft release matches TILE_FORMAT with its manifest', async () => {
    const downloadAsset = vi.fn<ReleaseClient['downloadAsset']>();
    const extractArchive = vi.fn<ReleaseClient['extractArchive']>();
    const archive = archiveAssetName(TILE_FORMAT);
    const manifest = manifestAssetName(TILE_FORMAT);
    const client: ReleaseClient = {
      async listReleases() {
        return [
          { tag_name: 'airspace-2026-12-15-9', draft: true, published_at: null, assets: [{ name: archive }, { name: manifest }] },
          { tag_name: 'airspace-2026-12-14-3', draft: false, published_at: '2026-12-14T05:00:00Z', assets: [{ name: archive }, { name: manifest }] },
          { tag_name: 'airspace-2026-12-07-2', draft: false, published_at: '2026-12-07T05:00:00Z', assets: [{ name: archive }] }
        ];
      },
      downloadAsset,
      extractArchive
    };

    const result = await checkAirspaceReleases({ repo: 'avlayers/av-layers', client });

    expect(result).toEqual({
      primaryTag: 'airspace-2026-12-14-3',
      selectedTags: ['airspace-2026-12-14-3'],
      skippedLegacy: ['airspace-2026-12-07-2'],
      warnings: [`Skipping unverified airspace release airspace-2026-12-07-2 without ${manifest}`]
    });
    expect(downloadAsset).not.toHaveBeenCalled();
    expect(extractArchive).not.toHaveBeenCalled();

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await runCli(['check', '--repo', 'avlayers/av-layers'], client);
      expect(logSpy).toHaveBeenCalledWith(`::warning::Skipping unverified airspace release airspace-2026-12-07-2 without ${manifest}`);
      expect(logSpy).toHaveBeenCalledWith(`Airspace release check passed: airspace-2026-12-14-3`);
    } finally {
      logSpy.mockRestore();
    }
    expect(downloadAsset).not.toHaveBeenCalled();
  });

  it('fails closed when no published release matches TILE_FORMAT or an explicit --format', async () => {
    const nextFormat = TILE_FORMAT + 1;
    const client: ReleaseClient = {
      async listReleases() {
        return [
          {
            tag_name: 'airspace-2026-12-15-2',
            draft: true,
            published_at: null,
            assets: [{ name: archiveAssetName(nextFormat) }, { name: manifestAssetName(nextFormat) }]
          },
          {
            tag_name: 'airspace-2026-12-14-1',
            draft: false,
            published_at: '2026-12-14T05:00:00Z',
            assets: [{ name: archiveAssetName(TILE_FORMAT) }, { name: manifestAssetName(TILE_FORMAT) }]
          }
        ];
      },
      async downloadAsset() { throw new Error('downloadAsset must not be called by check'); },
      async extractArchive() { throw new Error('extractArchive must not be called by check'); }
    };

    await expect(
      runCli(['check', '--repo', 'avlayers/av-layers', '--format', String(nextFormat)], client)
    ).rejects.toThrow(new RegExp(`No published airspace release found for tile format v${nextFormat} \\(published formats: v${TILE_FORMAT}\\)`));
  });

  it('passes on the newest release with its manifest and warns about a newer one without', async () => {
    const archive = archiveAssetName(TILE_FORMAT);
    const manifest = manifestAssetName(TILE_FORMAT);
    const client: ReleaseClient = {
      async listReleases() {
        return [
          { tag_name: 'airspace-2026-12-14-2', draft: false, published_at: '2026-12-14T05:00:00Z', assets: [{ name: archive }] },
          { tag_name: 'airspace-2026-12-07-1', draft: false, published_at: '2026-12-07T05:00:00Z', assets: [{ name: archive }, { name: manifest }] }
        ];
      },
      async downloadAsset() { throw new Error('downloadAsset must not be called by check'); },
      async extractArchive() { throw new Error('extractArchive must not be called by check'); }
    };

    await expect(checkAirspaceReleases({ repo: 'avlayers/av-layers', client })).resolves.toMatchObject({
      primaryTag: 'airspace-2026-12-07-1',
      warnings: [`Skipping unverified airspace release airspace-2026-12-14-2 without ${manifest}`]
    });
  });

  it('rejects invalid --format values in check CLI', async () => {
    const client: ReleaseClient = {
      async listReleases() { return []; },
      async downloadAsset() { throw new Error('unexpected'); },
      async extractArchive() { throw new Error('unexpected'); }
    };

    await expect(runCli(['check', '--repo', 'avlayers/av-layers', '--format', '0'], client)).rejects.toThrow(/Invalid --format value/);
    await expect(runCli(['check', '--repo', 'avlayers/av-layers', '--format', 'abc'], client)).rejects.toThrow(/Invalid --format value/);
  });
});

it('refreshes the draft when the publisher or its tile contract changes', async () => {
  const workflow = await readFile('.github/workflows/airspace.yml', 'utf8');
  const paths = workflow.split('  push:')[1]?.split('  release:')[0];
  expect(paths).toContain('scripts/airspace*.ts');
  expect(paths).toContain('packages/contracts/src/airspace.ts');
});
