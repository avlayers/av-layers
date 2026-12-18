import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { runRidge } from './cli.js';

const build = 'ridge-v2-fa356a37-20261218T2316Z';

it('refuses a bad build id, a stray file or an empty build before any storage access', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ridge-'));
  await expect(runRidge(['upload', '--build', 'latest', '--dir', dir])).rejects.toThrow('Invalid ridge build id');
  await mkdir(join(dir, '10', '3'), { recursive: true });
  await expect(runRidge(['upload', '--build', build, '--dir', dir])).rejects.toThrow('No ridge tiles');
  await writeFile(join(dir, '10', '3', '07.ridge'), 'x');
  await expect(runRidge(['upload', '--build', build, '--dir', dir])).rejects.toThrow('Unexpected file in ridge build: 10/3/07.ridge');
});
