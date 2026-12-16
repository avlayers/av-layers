import { workflowAuthority } from '../apps/batch/src/authority.js';

/** A main-branch staging forecast workflow run for `model`. */
export function testAuthority(model = 'gfs') {
  return workflowAuthority({ GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'owner/repo', GITHUB_SHA: 'a'.repeat(40), GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: 'owner/repo/.github/workflows/forecast.yml@refs/heads/main', GITHUB_RUN_ID: '123', TARGET_ENV: 'staging', MODEL: model });
}
