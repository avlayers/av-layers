import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readCommittedBuild, recordPublishedBuild } from './published-build.js';

const A = '20261030T000000Z-00000000-0000-4000-8000-000000000000';
const B = '20261030T060000Z-00000000-0000-4000-8000-000000000001';
const publication = (buildId: string, status = 'committed') => JSON.stringify({ version: 1, status, buildId });

it('records one committed build and ignores a publication that has not committed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'published-build-'));
  await mkdir(join(root, 'builds', 'gfs', A), { recursive: true });
  await writeFile(join(root, 'builds', 'gfs', A, 'publication.json'), publication(A, 'publishing'));
  expect(await readCommittedBuild(root, 'gfs')).toBeUndefined();
  expect(await recordPublishedBuild(root, 'gfs', 'staging')).toBeUndefined();
  await writeFile(join(root, 'builds', 'gfs', A, 'publication.json'), publication(A));
  expect(await recordPublishedBuild(root, 'gfs', 'production')).toBe(A);
  expect(JSON.parse(await readFile(join(root, 'published.json'), 'utf8'))).toEqual({ model: 'gfs', environment: 'production', buildId: A });
  await expect(recordPublishedBuild(root, 'unknown', 'production')).rejects.toThrow('Unknown forecast model');
  await expect(recordPublishedBuild(root, 'gfs', 'preview')).rejects.toThrow();
});

it('refuses two committed publications and a build id that differs from its directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'published-build-'));
  await mkdir(join(root, 'builds', 'gfs', A), { recursive: true });
  await mkdir(join(root, 'builds', 'gfs', B), { recursive: true });
  await writeFile(join(root, 'builds', 'gfs', A, 'publication.json'), publication(B));
  expect(await readCommittedBuild(root, 'gfs')).toBeUndefined();
  await writeFile(join(root, 'builds', 'gfs', A, 'publication.json'), publication(A));
  await writeFile(join(root, 'builds', 'gfs', B, 'publication.json'), publication(B));
  await expect(readCommittedBuild(root, 'gfs')).rejects.toThrow('More than one committed publication');
  expect(await readCommittedBuild(root, 'icon')).toBeUndefined();
});
