import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { runRidge } from './cli.js';

const build = 'ridge-v2-fa356a37-20261218T2316Z';

it('refuses a bad build id, a stray file, an empty build or another build\'s manifest before any storage write', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ridge-'));
  await expect(runRidge(['upload', '--build', 'latest', '--dir', dir])).rejects.toThrow('Invalid ridge build id');
  await mkdir(join(dir, '10', '3'), { recursive: true });
  await expect(runRidge(['upload', '--build', build, '--dir', dir])).rejects.toThrow('No ridge tiles');
  await writeFile(join(dir, '10', '3', '07.ridge'), 'x');
  await expect(runRidge(['upload', '--build', build, '--dir', dir])).rejects.toThrow('Unexpected file in ridge build: 10/3/07.ridge');
  await writeFile(join(dir, 'manifest.bin'), Buffer.concat([Buffer.from('AVRM'), Buffer.alloc(9), Buffer.from('00000000', 'hex')]));
  await expect(runRidge(['upload', '--build', build, '--dir', dir, '--manifest'], { R2_BUCKET: 'b', CLOUDFLARE_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's' }))
    .rejects.toThrow(`manifest.bin does not belong to ${build}`);
});
