import { execFile as execFileCallback } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  archiveAssetName,
  buildAirspaceManifest,
  fetchAirspaceReleases,
  manifestAssetName,
  parseAirspaceManifest,
  parseTileCount,
  selectAirspaceReleases,
  sha256Hex,
  type GitHubRelease,
  type ReleaseClient
} from './airspace-release.js';

const execFile = promisify(execFileCallback);

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'airspace-release-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

interface FixtureRelease {
  readonly tag: string;
  readonly publishedAt: string;
  readonly format: number;
  readonly date: string;
  readonly sourceRevision: string;
  readonly tileKeys: readonly number[];
  readonly draft?: boolean;
  readonly omitManifest?: boolean;
  readonly overrideManifest?: string;
  readonly tamperArchive?: boolean;
}

async function buildFixtureClient(specs: readonly FixtureRelease[]): Promise<{
  readonly client: ReleaseClient;
  readonly downloaded: string[];
}> {
  const storeDir = await makeTempDir();
  const releases: GitHubRelease[] = [];
  const assetsByKey = new Map<string, string>();
  const downloaded: string[] = [];

  for (const spec of specs) {
    const relDir = join(storeDir, spec.tag);
    const tilesDir = join(relDir, 'tiles');
    await mkdir(join(tilesDir, '7', '64'), { recursive: true });
    await writeFile(join(tilesDir, 'tiles.json'), JSON.stringify(spec.tileKeys));
    await writeFile(join(tilesDir, '7', '64', '45.pbf'), Buffer.from(`pbf-${spec.tag}`));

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
  it('fails closed on an empty release list or when only drafts/non-airspace releases exist', () => {
    expect(() => selectAirspaceReleases([], 1)).toThrow(/No published airspace release found for tile format v1/);
    const onlyDrafts: GitHubRelease[] = [
      { tag_name: 'airspace-2026-12-14-1', draft: true, published_at: null, assets: [{ name: 'tiles-v1.tgz' }, { name: 'manifest-v1.json' }] },
      { tag_name: 'v1.0.0', draft: false, published_at: '2026-12-14T00:00:00Z', assets: [{ name: 'tiles-v1.tgz' }] }
    ];
    expect(() => selectAirspaceReleases(onlyDrafts, 1)).toThrow(/No published airspace release found for tile format v1/);
  });

  it('fails closed on a format bump when only older-format releases are published', () => {
    const v1Only: GitHubRelease[] = [
      { tag_name: 'airspace-2026-12-14-1', draft: false, published_at: '2026-12-14T00:00:00Z', assets: [{ name: 'tiles-v1.tgz' }, { name: 'manifest-v1.json' }] }
    ];
    expect(() => selectAirspaceReleases(v1Only, 2)).toThrow(/No published airspace release found for tile format v2 \(published formats: v1\)/);
  });

  it('fails closed when the newest matching release is missing its manifest', () => {
    const missingManifest: GitHubRelease[] = [
      { tag_name: 'airspace-2026-12-14-2', draft: false, published_at: '2026-12-14T00:00:00Z', assets: [{ name: 'tiles-v1.tgz' }] },
      { tag_name: 'airspace-2026-12-07-1', draft: false, published_at: '2026-12-07T00:00:00Z', assets: [{ name: 'tiles-v1.tgz' }, { name: 'manifest-v1.json' }] }
    ];
    expect(() => selectAirspaceReleases(missingManifest, 1)).toThrow(/airspace-2026-12-14-2 is missing manifest-v1\.json/);
  });
});

describe('fetchAirspaceReleases', () => {
  it('verifies and stages the two newest releases while dropping older ones', async () => {
    const destRoot = await makeTempDir();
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
    expect(result.warnings).toEqual([]);
    expect(JSON.parse(await readFile(join(destRoot, 'airspace-2026-12-14-3', 'tiles.json'), 'utf8'))).toEqual([10, 20, 30]);
    expect(JSON.parse(await readFile(join(destRoot, 'airspace-2026-12-07-2', 'tiles.json'), 'utf8'))).toEqual([10, 20]);
    expect(existsSync(join(destRoot, 'airspace-2026-11-30-1'))).toBe(false);
  });

  it('fails closed on archive SHA-256 digest mismatch without staging partial files', async () => {
    const destRoot = await makeTempDir();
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
    const destRoot = await makeTempDir();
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
    const destRoot = await makeTempDir();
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
  });

  it('fails closed when extracted tiles.json count disagrees with manifest.tileCount', async () => {
    const destRoot = await makeTempDir();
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
    const destRoot = await makeTempDir();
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
      'Skipping unverified legacy airspace release airspace-2026-11-10-1 without manifest-v1.json',
      'Airspace airspace-2026-11-15-2 is 29 days old'
    ]);
  });
});
