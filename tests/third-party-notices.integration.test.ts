import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { packagesFromSourceMap } from '../scripts/licenses.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BUILD_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_ENV: 'production',
  AV_API_BASE: process.env.AV_API_BASE ?? 'https://windy-av-api-production.jdorrance.workers.dev'
};
delete BUILD_ENV.VITEST;

function sourceMapPackages(distDir: string): Set<string> {
  const packages = new Set<string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.map')) {
        for (const pkg of packagesFromSourceMap(full)) packages.add(pkg);
      }
    }
  };
  walk(distDir);
  return packages;
}

function maplibreBundledPackages(appDir: string): readonly string[] {
  const mlDir = join(appDir, 'node_modules', 'maplibre-gl');
  const packages = new Set<string>();
  for (const rel of ['dist/maplibre-gl.mjs.map', 'dist/maplibre-gl-worker.mjs.map']) {
    const mapPath = join(mlDir, rel);
    if (existsSync(mapPath)) for (const pkg of packagesFromSourceMap(mapPath)) packages.add(pkg);
  }
  return [...packages].sort();
}

function parseBundledSection(notices: string): Map<string, string> {
  const section = notices.split('\n3. Bundled packages\n\n')[1];
  expect(section, 'Missing "3. Bundled packages" section').toBeDefined();
  const entries = new Map<string, string>();
  for (const block of section!.split(`\n\n${'='.repeat(72)}\n\n`)) {
    const [header = '', ...rest] = block.trim().split('\n');
    const match = /^(@?[^@\s]+)@([^\s]+)\s+\((.+)\)$/.exec(header);
    expect(match, `Malformed bundled notice header: ${header}`).not.toBeNull();
    entries.set(match![1]!, rest.join('\n').trim());
  }
  return entries;
}

function runViteBuild(appRel: string, outDir: string): void {
  const appDir = join(ROOT, appRel);
  const viteBin = join(appDir, 'node_modules/vite/bin/vite.js');
  const result = spawnSync(process.execPath, [viteBin, 'build', '--outDir', outDir], {
    cwd: appDir,
    env: BUILD_ENV,
    encoding: 'utf8'
  });
  if (result.status !== 0) {
    throw new Error(`vite build failed in ${appRel}:\n${result.stdout}\n${result.stderr}`);
  }
}

const COPYRIGHT_OR_LICENCE = /copyright|©|\bpermission is hereby granted\b|\bredistribution and use\b|\bapache license\b|\bcc0\b|\bpublic domain\b/i;

describe('built third-party notices', () => {
  let tmp: string;
  let previewDist: string;
  let webDist: string;

  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'av-built-notices-'));
    previewDist = join(tmp, 'preview');
    webDist = join(tmp, 'web');
    runViteBuild('apps/preview', previewDist);
    runViteBuild('apps/web', webDist);
  }, 180_000);

  afterAll(async () => {
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  for (const [label, appRel, noticeRel, distOf] of [
    ['v1 (preview)', 'apps/preview', 'THIRD_PARTY_NOTICES.txt', () => previewDist],
    ['v2 (web)', 'apps/web', 'v2/THIRD_PARTY_NOTICES.txt', () => webDist]
  ] as const) {
    it(`${label} ships copyright or licence text for every bundled package, including MapLibre's`, () => {
      const distDir = distOf();
      const noticesPath = join(distDir, noticeRel);
      expect(existsSync(noticesPath), `Missing ${noticeRel}`).toBe(true);
      const notices = readFileSync(noticesPath, 'utf8');
      const entries = parseBundledSection(notices);
      const expected = sourceMapPackages(distDir);
      if (expected.has('maplibre-gl')) {
        for (const pkg of maplibreBundledPackages(join(ROOT, appRel))) expected.add(pkg);
      }
      expect(expected.size).toBeGreaterThan(20);
      for (const pkg of [...expected].sort()) {
        const body = entries.get(pkg);
        expect(body, `${label} notices missing entry for ${pkg}`).toBeDefined();
        expect(body, `${label} notices missing copyright or licence text for ${pkg}`).toMatch(COPYRIGHT_OR_LICENCE);
      }
      expect(existsSync(join(distDir, 'MapLibre-LICENSE.txt'))).toBe(false);
    });
  }

  it('keeps THIRD_PARTY_NOTICES.txt out of the service worker precache list', () => {
    const sw = readFileSync(join(previewDist, 'sw.js'), 'utf8');
    expect(sw).not.toContain('THIRD_PARTY_NOTICES');
  });
});
