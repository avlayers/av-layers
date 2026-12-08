import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

it.each([
  ['--bbox', '-123,44,-121,45', '--detail', '-122,44,-121,45'],
  ['--bbox=-123,44,-121,45', '--detail=-122,44,-121,45']
])('accepts western bounds before validating the frame selection: %j', async (...args) => {
  await expect(promisify(execFile)(process.execPath, ['--import', 'tsx', 'scripts/pack-size.ts', ...args, '--frames=invalid']))
    .rejects.toMatchObject({ stderr: expect.stringContaining('Invalid --frames invalid') });
});
