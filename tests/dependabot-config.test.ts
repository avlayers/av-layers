import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../', import.meta.url));

interface WorkspaceConfig {
  minimumReleaseAge?: number;
  minimumReleaseAgeExclude?: string[];
}

interface DependabotConfig {
  updates?: Array<{
    'package-ecosystem'?: string;
    cooldown?: { 'default-days'?: number };
    groups?: Record<string, { 'update-types'?: string[] }>;
  }>;
}

describe('Dependabot and pnpm release-age config', () => {
  it('aligns pnpm minimumReleaseAge with Dependabot cooldown, excludes scopes only, and keeps majors out of the npm group', () => {
    const workspace = parse(readFileSync(`${root}pnpm-workspace.yaml`, 'utf8')) as WorkspaceConfig;
    const dependabot = parse(readFileSync(`${root}.github/dependabot.yml`, 'utf8')) as DependabotConfig;
    const npmUpdate = dependabot.updates?.find(u => u['package-ecosystem'] === 'npm');

    const cooldownDays = npmUpdate?.cooldown?.['default-days'] ?? 0;
    expect(cooldownDays).toBeGreaterThanOrEqual(14);
    expect(workspace.minimumReleaseAge).toBe(cooldownDays * 24 * 60);

    const excluded = workspace.minimumReleaseAgeExclude ?? [];
    expect(excluded).toEqual(expect.arrayContaining(['@modelcontextprotocol/*', '@anthropic-ai/*']));
    for (const pattern of excluded) {
      expect(pattern, 'Exclude scopes (e.g. @scope/*), not single packages').toMatch(/^@[a-z0-9._-]+\/\*$/);
    }

    expect(npmUpdate?.groups?.npm?.['update-types']).toEqual(['minor', 'patch']);
  });
});
