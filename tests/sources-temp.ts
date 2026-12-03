import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';

/** Per-test temporary directories and closeable resources; after each test the resources close first, then the directories go. */
export function useTempDirs() {
  const dirs: string[] = [], open: { close(): unknown }[] = [];
  afterEach(async () => {
    await Promise.all(open.splice(0).map(item => item.close()));
    await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
  });
  return {
    dir: async (prefix = 'av-source-') => { const dir = await mkdtemp(join(tmpdir(), prefix)); dirs.push(dir); return dir; },
    closeLater: <T extends { close(): unknown }>(item: T): T => { open.push(item); return item; }
  };
}
