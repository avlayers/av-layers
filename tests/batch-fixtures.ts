import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { workflowAuthority } from '../apps/batch/src/authority.js';

/** Registers cleanup in the calling test file and returns a factory of fresh temporary directories. */
export function temporaryRoots(): (name?: string) => Promise<string> {
  const roots: string[] = [];
  afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
  return async (name = 'batch') => {
    const root = await mkdtemp(join(tmpdir(), `av-${name}-`));
    roots.push(root);
    return root;
  };
}

/** A main-branch staging forecast workflow run for `model`. */
export function testAuthority(model = 'gfs') {
  return workflowAuthority({ GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'owner/repo', GITHUB_SHA: 'a'.repeat(40), GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: 'owner/repo/.github/workflows/forecast.yml@refs/heads/main', GITHUB_RUN_ID: '123', TARGET_ENV: 'staging', MODEL: model });
}
