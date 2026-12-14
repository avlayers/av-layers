// Workflow invariants actionlint cannot see: ordering, locks, credential isolation, the resume path and the env each operation reads.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { DEFAULT_MODEL } from '@av/contracts/models';
import { OPERATION_ENV, parseWorkflowEnv, type Operation } from './workflow-env.js';

const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('expected object');
  return value as Record<string, unknown>;
};
const list = (value: unknown): unknown[] => {
  if (!Array.isArray(value)) throw new Error('expected array');
  return value;
};
const workflow = (name: string): Record<string, unknown> =>
  record(parseYaml(readFileSync(fileURLToPath(new URL(`../.github/workflows/${name}`, import.meta.url)), 'utf8')));
const steps = (job: unknown) => list(record(job).steps).map(record);

describe('project runtime', () => {
  it('executes tests using the project Node runtime with real SQLite support', async () => {
    const project = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { engines: { node: string } };
    expect(process.versions.node).toBe(project.engines.node);
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(':memory:');
    try { expect(db.prepare('SELECT 1 AS value').get()?.value).toBe(1); }
    finally { db.close(); }
  });
});

describe('declarative workflows', () => {
  it('verifies code before global terrain writes and requires every fixed shard before publication', () => {
    const terrain = workflow('terrain.yml'), jobs = record(terrain.jobs);
    expect(Object.keys(record(terrain.on))).toEqual(['workflow_dispatch']);
    expect(record(terrain.concurrency)['cancel-in-progress']).toBe(false);
    expect(record(jobs.verify).uses).toBe('./.github/workflows/ci.yml');
    expect(record(jobs.inventory).needs).toBe('verify');
    const sync = record(jobs.sync), strategy = record(sync.strategy);
    expect(sync.needs).toBe('inventory');
    expect(strategy['fail-fast']).toBe(false);
    const shards = list(record(strategy.matrix).shard);
    expect(shards).toEqual(Array.from({ length: shards.length }, (_, index) => index));
    expect(shards.length).toBeGreaterThan(1);
    expect(shards.length).toBeLessThanOrEqual(64);
    expect(record(sync.env).SHARDS).toBe('${{ strategy.job-total }}');
    expect(record(jobs.publish).needs).toEqual(['inventory', 'sync']);
    expect(record(jobs.publish).if).toBeUndefined();
    for (const name of ['inventory', 'sync', 'publish']) {
      for (const step of steps(jobs[name])) {
        if (String(step.uses).startsWith('actions/upload-artifact@')) expect(record(step.with).overwrite).toBe(true);
        if (typeof step.run === 'string') expect(step.run).not.toMatch(/operations forecast|operations deploy|pnpm forecast/);
      }
    }
  });

  it('gates deploy on every CI job, smokes included', () => {
    const deploy = record(workflow('deploy.yml').jobs);
    expect(record(deploy.verify).uses).toBe('./.github/workflows/ci.yml');
    expect(record(deploy.deploy).needs).toBe('verify');
    const ci = record(workflow('ci.yml').jobs);
    expect(steps(ci.verify).some(step => step.run === 'pnpm verify:ci')).toBe(true);
    expect(steps(ci.integration).some(step => step.run === 'pnpm test:integration')).toBe(true);
    const smoke = steps(ci.smoke).map(step => String(step.run));
    expect(smoke.some(run => run.includes('--with rasterio==1.4.3 --with numpy==2.2.6'))).toBe(true);
    expect(smoke).toContain('pnpm smoke:packs');
  });

  it('emits airspace release manifests and verifies their digests in deploy', () => {
    const airspace = steps(record(workflow('airspace.yml').jobs).refresh);
    const releaseRun = String(airspace.find(step => step.name === 'Release')?.run);
    expect(releaseRun).toContain('node --import tsx scripts/airspace-release.ts manifest');
    expect(releaseRun).toContain('manifest-v$format.json');
    const deploy = steps(record(workflow('deploy.yml').jobs).deploy);
    expect(deploy.find(step => step.name === 'Fetch airspace')?.run)
      .toBe('node --import tsx scripts/airspace-release.ts fetch --repo "$GITHUB_REPOSITORY" --dest apps/preview/public/airspace');
  });

  it('serializes forecast and maintenance per environment and model', () => {
    // av-clock's cycle event (docs/extensions.md).
    expect(record(workflow('forecast.yml').on).repository_dispatch).toEqual({ types: ['upstream-cycle-ready'] });
    expect(steps(record(workflow('forecast.yml').jobs).select).find(step => step.id === 'dispatch'))
      .toMatchObject({ if: "github.event_name == 'repository_dispatch'", run: 'node --import tsx scripts/forecast-dispatch.ts' });
    const caller = record(record(workflow('forecast.yml').jobs).forecast), lock = record(caller.concurrency);
    expect(workflow('forecast.yml').concurrency).toBeUndefined();
    expect(workflow('forecast-model.yml').concurrency).toBeUndefined();
    expect(lock).toEqual({ group: 'forecast-${{ needs.select.outputs.environment }}-${{ matrix.model }}', 'cancel-in-progress': false });
    // Cleanup takes the forecast lock; rollback and read-only report take their own locks so neither waits behind or replaces a forecast.
    expect(workflow('maintenance.yml').concurrency).toEqual({ ...lock, group: "${{ inputs.action == 'rollback' && 'rollback' || inputs.action == 'report' && 'report' || 'forecast' }}-${{ inputs.environment || 'production' }}-${{ inputs.model }}" });
    // Forecast workflow always enables numeric wind map-data now that lift rasters are retired.
    expect(record(caller.with)['wind-data']).toBe(true);
    expect(record(workflow('forecast-model.yml').env).AV_NUMERIC_WIND).toBe("${{ inputs['wind-data'] }}");
  });

  it('scopes publication credentials to the selected environment and to the steps that use them', () => {
    const jobs = record(workflow('forecast-model.yml').jobs);
    const stepSecret = (job: unknown, run: string) => record(steps(job).find(step => step.run === run)!.env).R2_SECRET_ACCESS_KEY;
    for (const [name, run] of [['prepare', 'pnpm operations forecast-terrain'], ['prepare', 'pnpm operations forecast-plan'], ['build-publish', 'pnpm operations forecast']]) {
      expect(record(jobs[name]).environment).toBe('${{ inputs.environment }}');
      expect(stepSecret(jobs[name], run)).toBe('${{ secrets.R2_SECRET_ACCESS_KEY }}');
    }
    const series = record(record(workflow('forecast-series.yml').jobs).series);
    expect(series.environment).toBe('${{ matrix.environment }}');
    expect(stepSecret(series, 'pnpm operations forecast-series')).toBe('${{ secrets.R2_SECRET_ACCESS_KEY }}');
    const maintenance = record(record(workflow('maintenance.yml').jobs).maintain);
    expect(maintenance.environment).toBe("${{ inputs.environment || 'production' }}");
    expect(stepSecret(maintenance, 'pnpm operations maintenance')).toBe('${{ secrets.R2_SECRET_ACCESS_KEY }}');
  });

  it('keeps secrets out of workflow and job env, so checkout and dependency installation never see them', () => {
    const names = readdirSync(fileURLToPath(new URL('../.github/workflows/', import.meta.url))).filter(name => name.endsWith('.yml'));
    expect(names.length).toBeGreaterThan(5);
    for (const name of names) {
      const file = workflow(name), scopes = [file.env, ...Object.values(record(file.jobs)).map(job => record(job).env)];
      for (const env of scopes) for (const [key, value] of Object.entries(env ? record(env) : {})) expect(String(value), `${name} ${key}`).not.toMatch(/secrets\s*[.[]/);
    }
  });

  it('copies a committed build from its own workflow, off the forecast lock', () => {
    const model = workflow('forecast-model.yml'), publisher = record(record(model.jobs)['build-publish']);
    expect(record(model.jobs).series).toBeUndefined();
    expect(record(record(model.on).workflow_call).outputs).toMatchObject({ 'build-id': { value: '${{ jobs.build-publish.outputs.build-id }}' } });
    expect(record(publisher.outputs)['build-id']).toBe('${{ steps.published.outputs.build-id }}');
    const published = steps(publisher);
    expect(published.find(step => step.id === 'published')).toMatchObject({ if: 'always()', run: 'node --import tsx scripts/published-build.ts' });
    const pin = published.find(step => step.name === 'Upload published build')!;
    expect(pin.if).toBe("${{ always() && steps.published.outputs.build-id != '' }}");
    expect(record(pin.with).name).toBe('forecast-published-${{ env.MODEL }}');
    const series = workflow('forecast-series.yml'), jobs = record(series.jobs), copy = record(jobs.series);
    expect(record(series.on).workflow_run).toEqual({ workflows: ['Forecast'], types: ['completed'] });
    expect(record(copy.concurrency)).toEqual({ group: 'forecast-series-${{ matrix.environment }}-${{ matrix.model }}', 'cancel-in-progress': false });
    expect(copy.environment).toBe('${{ matrix.environment }}');
    expect(record(copy.env).SERIES_BUILD_ID).toBe('${{ matrix.buildId }}');
    expect(record(copy.env).RESUME_RUN_ID).toBe('');
    expect(copy.permissions).toEqual({ contents: 'read' });
    expect(steps(copy).find(step => step.run === 'pnpm operations forecast-series')).toBeTruthy();
    const discover = record(jobs.discover);
    expect(String(discover.if)).toContain("github.event.workflow_run.head_branch == 'main'");
    expect(steps(discover).find(step => step.run === 'node --import tsx scripts/series-dispatch.ts list')?.env).toMatchObject({ GH_TOKEN: '${{ github.token }}' });
    expect(record(discover.env ?? {}).R2_SECRET_ACCESS_KEY).toBeUndefined();
  });

  it('isolates forecast shards from publication credentials and preserves the resume path', () => {
    const forecast = workflow('forecast-model.yml'), jobs = record(forecast.jobs), shard = record(jobs.shard), publisher = record(jobs['build-publish']);
    const prepare = record(jobs.prepare), runs = steps(prepare).map(step => step.run);
    expect(prepare.if).toBe("${{ github.ref == 'refs/heads/main' && !inputs['resume-run-id'] }}");
    // Terrain is prepared in the planning job, before admission.
    expect(runs.indexOf('pnpm operations forecast-terrain')).toBeGreaterThanOrEqual(0);
    expect(runs.indexOf('pnpm operations forecast-terrain')).toBeLessThan(runs.indexOf('pnpm operations forecast-plan'));
    expect(record(shard.strategy)['fail-fast']).toBe(false);
    expect(shard.needs).toBe('prepare');
    expect(shard.permissions).toEqual({ contents: 'read' });
    const selected = '${{ secrets.FORECAST_SHARD_CREDENTIAL_KEY }}';
    const account = '${{ secrets.CLOUDFLARE_ACCOUNT_ID }}';
    expect(record(steps(shard).find(step => step.run === 'pnpm operations forecast-shard')!.env)).toEqual({ CLOUDFLARE_ACCOUNT_ID: account, FORECAST_SHARD_CREDENTIAL_KEY: selected });
    expect(record(steps(prepare).find(step => step.run === 'pnpm operations forecast-plan')!.env)).toEqual({ CLOUDFLARE_ACCOUNT_ID: account,
      R2_ACCESS_KEY_ID: '${{ secrets.R2_ACCESS_KEY_ID }}', R2_SECRET_ACCESS_KEY: '${{ secrets.R2_SECRET_ACCESS_KEY }}',
      CLOUDFLARE_API_TOKEN: '${{ secrets.CLOUDFLARE_API_TOKEN }}', FORECAST_SHARD_CREDENTIAL_KEY: selected });
    for (const env of [record(forecast.env), record(shard.env)]) {
      for (const key of ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_SHARD_ACCESS_KEY_ID', 'R2_SHARD_SECRET_ACCESS_KEY', 'FORECAST_SHARD_CREDENTIAL_KEY']) expect(env[key]).toBeUndefined();
    }
    // Only the publisher calls gh (resume download, current-main check).
    for (const env of [record(forecast.env), record(shard.env), record(prepare.env)]) expect(env.GH_TOKEN).toBeUndefined();
    expect(record(publisher.env).GH_TOKEN).toBe('${{ github.token }}');
    for (const env of [record(forecast.env), record(shard.env), record(publisher.env), record(prepare.env)]) {
      for (const key of ['CLOUDFLARE_API_TOKEN', 'GH_CREDENTIAL_ISSUER_TOKEN']) expect(env[key]).toBeUndefined();
      expect(Object.keys(env).filter(key => /^FORECAST_.+_SHARD_CREDENTIAL_KEY$/.test(key))).toEqual([]);
    }
    expect(record(publisher.env).FORECAST_SHARD_CREDENTIAL_KEY).toBeUndefined();
    const published = steps(publisher);
    for (const step of published) expect(step.env && record(step.env).FORECAST_SHARD_CREDENTIAL_KEY).toBeFalsy();
    expect(publisher.needs).toEqual(['prepare', 'shard']);
    expect(String(publisher.if)).toContain("needs.shard.result == 'success'");
    expect(String(publisher.if)).toContain("inputs['resume-run-id']");
    expect(published.find(step => step.run === 'pnpm operations forecast')?.if).toBeUndefined();
    // The publisher reads the plan and the R2 receipts, never shard payload artifacts.
    expect(published.filter(step => String(step.uses).startsWith('actions/download-artifact@')).map(step => record(step.with).name ?? record(step.with).pattern))
      .toEqual(['${{ needs.prepare.outputs.artifact }}', '${{ needs.prepare.outputs.artifact }}-payload-*']);
    const plan = steps(prepare).find(step => String(step.uses).startsWith('actions/upload-artifact@') && step.if === "steps.plan.outputs.ready == 'true'")!;
    for (const part of ['output/coverage/', 'output/shard-credentials.json', 'output/terrain/prepared/*/manifest.json']) expect(String(record(plan.with).path)).toContain(part);
    const bundle = published.find(step => step.name === 'Upload resumable build records')!;
    expect(bundle.if).toBe('always()');
    expect(record(bundle.with).name).toBe('forecast-${{ env.MODEL }}-${{ github.run_id }}');
    for (const part of ['output/plan.json', 'output/workflow.json', 'output/shards/*/*.json', 'output/builds/*/*/*.json', 'output/coverage/']) expect(String(record(bundle.with).path)).toContain(part);
    for (const step of [...steps(shard), ...published]) if (String(step.uses).startsWith('actions/upload-artifact@')) expect(String(record(step.with).path)).not.toContain('shard-credentials.json');
  });

  // Each `pnpm operations` step's env, with representative inputs substituted, parses with that operation's schema.
  it.each([
    { label: 'defaults', environment: 'staging', flag: 'false', resume: '', build: '' },
    { label: 'set', environment: 'production', flag: 'true', resume: '123', build: '20261030T000000Z-00000000-0000-4000-8000-000000000000' }
  ])('passes every variable each operation reads ($label inputs)', ({ environment, flag, resume, build }) => {
    const terrainCatalog = String(record(record(record(workflow('forecast-model.yml').jobs).prepare).env).TERRAIN_CATALOG_REF);
    const values: Record<string, string> = {
      '${{ inputs.environment }}': environment, "${{ inputs.environment || 'production' }}": environment, '${{ inputs.model }}': DEFAULT_MODEL,
      "${{ inputs.cycle || '' }}": '', "${{ inputs['allow-same-cycle'] || false }}": flag, "${{ inputs['resume-run-id'] || '' }}": resume,
      "${{ inputs['retain-full-artifacts'] || false }}": flag, "${{ inputs['wind-data'] }}": flag,
      '${{ inputs.action }}': build ? 'rollback' : 'cleanup', "${{ inputs['build-id'] }}": build, '${{ matrix.shard.id }}': '0',
      '${{ matrix.environment }}': environment, '${{ matrix.model }}': DEFAULT_MODEL, '${{ matrix.buildId }}': build,
      '${{ vars.API_BASE_URL }}': 'https://api.example/', '${{ vars.PAGES_PROJECT_NAME }}': 'windy-av-preview',
      '${{ secrets.CLOUDFLARE_ACCOUNT_ID }}': '0'.repeat(32), '${{ secrets.CLOUDFLARE_API_TOKEN }}': 'token', '${{ secrets.FORECAST_SHARD_CREDENTIAL_KEY }}': 'ab'.repeat(32),
      '${{ secrets.R2_ACCESS_KEY_ID }}': 'access', '${{ secrets.R2_SECRET_ACCESS_KEY }}': 'secret', [terrainCatalog]: '{}'
    };
    const runner = { GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1' };
    const checked = new Set<string>();
    for (const name of ['forecast-model.yml', 'forecast-series.yml', 'maintenance.yml', 'deploy.yml']) {
      const file = workflow(name);
      for (const job of Object.values(record(file.jobs)).map(record)) {
        for (const step of job.steps ? steps(job) : []) {
          const operation = /^pnpm operations ([\w-]+)$/.exec(String(step.run))?.[1] as Operation | undefined;
          if (!operation) continue;
          const env: Record<string, unknown> = { ...record(file.env ?? {}), ...record(job.env ?? {}), ...record(step.env ?? {}) };
          const read = Object.fromEntries(OPERATION_ENV[operation].filter(key => key in env).map(key => {
            const value = String(env[key]);
            if (!(value in values)) throw new Error(`${name} ${operation} ${key}: no representative value for ${value}`);
            return [key, values[value]];
          }));
          expect(() => parseWorkflowEnv(OPERATION_ENV[operation], { ...runner, ...read }), `${name} ${operation}`).not.toThrow();
          checked.add(operation);
        }
      }
    }
    expect([...checked].sort()).toEqual(Object.keys(OPERATION_ENV).sort());
  });
});
