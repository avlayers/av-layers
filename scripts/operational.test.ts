// Workflow invariants actionlint cannot see: ordering, locks, credential isolation, the resume path and the env each operation reads.
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
    expect(record(jobs.verify).if).toBe("github.ref == 'refs/heads/main'");
    expect(record(jobs.verify).uses).toBe('./.github/workflows/ci.yml');
    expect(record(jobs.inventory).if).toBe("github.ref == 'refs/heads/main'");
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
    // operations.ts deploys a green commit that main moved past; one run at a time keeps production moving forward.
    expect(workflow('deploy.yml').concurrency).toEqual({ group: "deploy-${{ inputs.environment || 'production' }}", 'cancel-in-progress': false });
    const ci = record(workflow('ci.yml').jobs);
    expect(steps(ci.verify).some(step => step.run === 'pnpm verify:ci')).toBe(true);
    expect(steps(ci.integration).some(step => step.run === 'pnpm test:integration')).toBe(true);
    const smoke = steps(ci.smoke).map(step => String(step.run));
    expect(smoke.some(run => run.includes('pnpm smoke:packs'))).toBe(true);
    expect(smoke.some(run => run.includes('pnpm smoke:resume'))).toBe(true);
  });

  it('closes the deploy-failure issue only on a run that released and passed its /healthz check', () => {
    const jobs = record(workflow('deploy.yml').jobs), deploy = record(jobs.deploy), alert = record(jobs.alert);
    expect(steps(deploy).find(step => step.run === 'pnpm operations deploy')?.id).toBe('release');
    expect(record(deploy.outputs).deployed).toBe('${{ steps.release.outputs.deployed }}');
    expect(record(alert.env).SUCCEEDED).toBe("${{ needs.verify.result == 'success' && needs.deploy.result == 'success' && needs.deploy.outputs.deployed == 'true' }}");
  });

  it('pins every uv --with package to one version', () => {
    const dir = new URL('../.github/workflows/', import.meta.url);
    const text = readdirSync(dir).filter(name => name.endsWith('.yml')).map(name => readFileSync(new URL(name, dir), 'utf8')).join('\n');
    const specs = [...text.matchAll(/\buv run\b.*$/gm)].flatMap(([line]) => [...line.matchAll(/--with (\S+)/g)].map(match => match[1]!));
    expect(specs.length).toBeGreaterThan(0);
    for (const spec of specs) expect(spec).toMatch(/^[\w.-]+==[\w.]+$/);
  });

  it('emits airspace release manifests and verifies their digests in deploy', () => {
    const airspace = steps(record(workflow('airspace.yml').jobs).refresh);
    const releaseRun = String(airspace.find(step => step.name === 'Release')?.run);
    expect(releaseRun).toContain('node --import tsx scripts/airspace-release.ts manifest');
    expect(releaseRun).toContain('manifest-v$format.json');
    const deploy = steps(record(workflow('deploy.yml').jobs).deploy);
    expect(deploy.find(step => step.name === 'Fetch airspace')?.run).toContain('scripts/airspace-release.ts fetch');
  });

  it('serializes forecast and maintenance per environment and model', () => {
    // av-clock's cycle event (docs/extensions.md).
    expect(record(workflow('forecast.yml').on).repository_dispatch).toEqual({ types: ['upstream-cycle-ready'] });
    expect(steps(record(workflow('forecast.yml').jobs).select).find(step => step.id === 'dispatch'))
      .toMatchObject({ if: "github.event_name == 'repository_dispatch'", run: 'node --import tsx scripts/forecast-dispatch.ts' });
    const caller = record(record(workflow('forecast.yml').jobs).forecast), lock = record(caller.concurrency);
    const modelWorkflow = workflow('forecast-model.yml'), maintenanceWorkflow = workflow('maintenance.yml');
    const maintainJob = record(record(maintenanceWorkflow.jobs).maintain);
    expect(workflow('forecast.yml').concurrency).toBeUndefined();
    // The next test simulates these groups; a queued run here never cancels a running one.
    for (const queue of [lock, modelWorkflow.concurrency, maintenanceWorkflow.concurrency, maintainJob.concurrency]) expect(record(queue)['cancel-in-progress']).toBe(false);
    // Forecast workflow always enables numeric wind map-data now that lift rasters are retired.
    expect(record(caller.with)['wind-data']).toBe(true);
    expect(record(modelWorkflow.env).AV_NUMERIC_WIND).toBe("${{ inputs['wind-data'] }}");
  });

  it('prevents manual cleanup from displacing a queued fresher forecast while serializing R2 writes and preserving isolated rollback/report locks', () => {
    const evaluateGroup = (template: string, ctx: { environment: string; model: string; action?: 'rollback' | 'cleanup' | 'report' }): string => {
      const env = ctx.environment || 'production';
      if (template === 'forecast-${{ needs.select.outputs.environment }}-${{ matrix.model }}') return `forecast-${env}-${ctx.model}`;
      if (template === 'forecast-storage-${{ inputs.environment }}-${{ inputs.model }}') return `forecast-storage-${env}-${ctx.model}`;
      if (template === "${{ inputs.action }}-${{ inputs.environment || 'production' }}-${{ inputs.model }}") return `${ctx.action}-${env}-${ctx.model}`;
      if (template === "${{ inputs.action == 'cleanup' && format('forecast-storage-{0}-{1}', inputs.environment || 'production', inputs.model) || format('{0}-run-{1}-{2}', inputs.action, inputs.environment || 'production', inputs.model) }}") {
        return ctx.action === 'cleanup' ? `forecast-storage-${env}-${ctx.model}` : `${ctx.action}-run-${env}-${ctx.model}`;
      }
      throw new Error(`Unexpected concurrency group template: ${template}`);
    };
    const forecastOuterTpl = String(record(record(record(workflow('forecast.yml').jobs).forecast).concurrency).group);
    const forecastInnerTpl = String(record(workflow('forecast-model.yml').concurrency).group);
    const maintOuterTpl = String(record(workflow('maintenance.yml').concurrency).group);
    const maintInnerTpl = String(record(record(record(workflow('maintenance.yml').jobs).maintain).concurrency).group);

    // GitHub Actions concurrency model (cancel-in-progress: false): 1 running + 1 pending slot per group; a second pending run evicts the first.
    const groups = new Map<string, { running: string | null; pending: string | null }>();
    const evicted: Array<{ group: string; run: string; by: string }> = [];
    const slot = (group: string) => {
      let state = groups.get(group);
      if (!state) { state = { running: null, pending: null }; groups.set(group, state); }
      return state;
    };
    const acquire = (group: string, run: string): 'running' | 'pending' => {
      const state = slot(group);
      if (!state.running) { state.running = run; return 'running'; }
      if (state.pending) evicted.push({ group, run: state.pending, by: run });
      state.pending = run;
      return 'pending';
    };
    const release = (group: string, run: string): string | null => {
      const state = slot(group);
      expect(state.running).toBe(run);
      state.running = state.pending;
      state.pending = null;
      return state.running;
    };

    const target = { environment: 'production', model: 'gfs' };
    const forecastOuter = evaluateGroup(forecastOuterTpl, target);
    const forecastInner = evaluateGroup(forecastInnerTpl, target);
    const cleanupOuter = evaluateGroup(maintOuterTpl, { ...target, action: 'cleanup' });
    const cleanupInner = evaluateGroup(maintInnerTpl, { ...target, action: 'cleanup' });
    expect(cleanupOuter).not.toBe(forecastOuter);
    expect(cleanupInner).toBe(forecastInner);

    // 1. Running build acquires outer forecast queue and inner storage lock (covering shard uploads and publish()).
    expect(acquire(forecastOuter, 'forecast-00z')).toBe('running');
    expect(acquire(forecastInner, 'forecast-00z')).toBe('running');

    // 2. Fresher cycle queues in forecast-<env>-<model> without entering forecast-model.yml yet.
    expect(acquire(forecastOuter, 'forecast-06z')).toBe('pending');

    // 3. Manual cleanup enters cleanup-<env>-<model> and waits on forecast-storage-<env>-<model>; forecast-06z is not evicted.
    expect(acquire(cleanupOuter, 'cleanup-1')).toBe('running');
    expect(acquire(cleanupInner, 'cleanup-1')).toBe('pending');
    expect(evicted).toEqual([]);
    expect(slot(forecastOuter)).toEqual({ running: 'forecast-00z', pending: 'forecast-06z' });
    expect(slot(forecastInner)).toEqual({ running: 'forecast-00z', pending: 'cleanup-1' });

    // 4. A second manual cleanup queues behind cleanup-1 on cleanup-<env>-<model> and never touches forecast or storage slots.
    expect(acquire(cleanupOuter, 'cleanup-2')).toBe('pending');
    expect(evicted).toEqual([]);

    // 5. #493: rollback and report run immediately in isolated groups that never collide with forecast, cleanup, or their own workflow locks.
    for (const action of ['rollback', 'report'] as const) {
      const outer = evaluateGroup(maintOuterTpl, { ...target, action });
      const inner = evaluateGroup(maintInnerTpl, { ...target, action });
      expect(outer).not.toBe(inner);
      expect([forecastOuter, forecastInner, cleanupOuter]).not.toContain(outer);
      expect([forecastOuter, forecastInner, cleanupOuter]).not.toContain(inner);
      expect(acquire(outer, `${action}-1`)).toBe('running');
      expect(acquire(inner, `${action}-1`)).toBe('running');
      release(inner, `${action}-1`);
      release(outer, `${action}-1`);
    }

    // 6. forecast-00z finishes: cleanup-1 acquires storage exclusively while forecast-06z enters forecast-model.yml and waits on storage.
    expect(release(forecastInner, 'forecast-00z')).toBe('cleanup-1');
    expect(release(forecastOuter, 'forecast-00z')).toBe('forecast-06z');
    expect(acquire(forecastInner, 'forecast-06z')).toBe('pending');
    expect(slot(forecastInner)).toEqual({ running: 'cleanup-1', pending: 'forecast-06z' });
    expect(evicted).toEqual([]);

    // 7. cleanup-1 finishes: forecast-06z acquires storage exclusively while cleanup-2 promotes on cleanup-<env>-<model> and waits on storage.
    expect(release(cleanupInner, 'cleanup-1')).toBe('forecast-06z');
    expect(release(cleanupOuter, 'cleanup-1')).toBe('cleanup-2');
    expect(acquire(cleanupInner, 'cleanup-2')).toBe('pending');
    expect(slot(forecastInner)).toEqual({ running: 'forecast-06z', pending: 'cleanup-2' });

    // 8. forecast-06z finishes: cleanup-2 runs and completes with zero evictions across all runs.
    expect(release(forecastInner, 'forecast-06z')).toBe('cleanup-2');
    expect(release(forecastOuter, 'forecast-06z')).toBeNull();
    expect(release(cleanupInner, 'cleanup-2')).toBeNull();
    expect(release(cleanupOuter, 'cleanup-2')).toBeNull();
    expect(evicted).toEqual([]);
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

    const archiveWf = workflow('forecast-archive.yml'), archiveJobs = record(archiveWf.jobs);
    const archiveDiscover = record(archiveJobs.discover), archiveRun = record(archiveJobs.archive);
    expect(String(archiveDiscover.if)).not.toContain("conclusion == 'success'");
    expect(String(archiveDiscover.if)).toContain("github.event.workflow_run.head_branch == 'main'");
    for (const job of [discover, archiveDiscover]) {
      expect(steps(job).find(step => step.id === 'matrix')?.env).toMatchObject({
        PUBLISHED_DIR: 'published', ARTIFACT_NAMES: '${{ steps.list.outputs.names }}'
      });
    }
    expect(archiveRun.environment).toBe('${{ matrix.environment }}');
    expect(record(archiveRun.concurrency)).toEqual({ group: 'forecast-archive-${{ matrix.environment }}', 'cancel-in-progress': false });
  });

  it('runs plan, shards and publish at the served commit when it is on main and its forecast YAML matches HEAD', () => {
    const jobs = record(workflow('forecast-model.yml').jobs), prepare = record(jobs.prepare);
    const resolve = steps(prepare)[0]!, checkout = (job: unknown) => record(steps(job).find(step => String(step.uses).startsWith('actions/checkout@'))!.with).ref;
    expect(resolve).toMatchObject({ id: 'revision', env: { GH_TOKEN: '${{ github.token }}', PIN: '${{ inputs.ref }}' } });
    expect(String(resolve.run)).not.toContain('${{');
    expect(record(prepare.outputs).revision).toBe('${{ steps.revision.outputs.revision }}');
    expect(checkout(prepare)).toBe('${{ steps.revision.outputs.revision }}');
    expect(checkout(jobs.shard)).toBe('${{ needs.prepare.outputs.revision }}');
    expect(checkout(jobs['build-publish'])).toBe("${{ inputs['resume-run-id'] && github.sha || needs.prepare.outputs.revision }}");
    expect(record(record(record(workflow('forecast.yml').jobs).forecast).with).ref).toBe("${{ inputs.ref || '' }}");

    const served = 'b'.repeat(40), head = 'a'.repeat(40), bin = mkdtempSync(join(tmpdir(), 'forecast-revision-'));
    // Fakes: curl returns FAKE_HEALTHZ (FAKE_HEALTHZ_AFTER once `sleep` ran); gh answers GITHUB_SHA's passed push deploys with
    // FAKE_PASSED, deploy runs in flight with FAKE_RUNNING (0 once `sleep` ran), compare with FAKE_STATUS and contents with
    // FAKE_BLOB, or `head-blob` at GITHUB_SHA.
    writeFileSync(join(bin, 'sleep'), `#!/bin/sh\necho >> ${join(bin, 'slept')}\n`);
    writeFileSync(join(bin, 'curl'), `#!/bin/sh\n[ -e ${join(bin, 'slept')} ] && printf %s "$FAKE_HEALTHZ_AFTER" || printf %s "$FAKE_HEALTHZ"\n`);
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncase "$2" in */deploy.yml/runs?head_sha=${head}\\&branch=main\\&event=push) [ "$FAKE_PASSED" = fail ] && exit 1; echo "$FAKE_PASSED";;
  */deploy.yml/runs*) [ "$FAKE_RUNNING" = fail ] && exit 1; [ -e ${join(bin, 'slept')} ] && echo 0 || echo "$FAKE_RUNNING";;
  */compare/*) [ "$FAKE_STATUS" = fail ] && exit 1; echo "$FAKE_STATUS";; *ref=${head}) echo head-blob;; *) echo "$FAKE_BLOB";; esac\n`);
    for (const name of ['sleep', 'curl', 'gh']) chmodSync(join(bin, name), 0o755);
    const run = (env: Record<string, string>) => {
      const output = join(bin, 'output'), summary = join(bin, 'summary');
      writeFileSync(output, ''); writeFileSync(summary, ''); rmSync(join(bin, 'slept'), { force: true });
      const result = spawnSync('bash', ['-c', String(resolve.run)], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, API_BASE_URL: 'https://api.example/',
        GITHUB_REPOSITORY: 'owner/repo', GITHUB_SHA: head, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, PIN: '',
        FAKE_HEALTHZ: JSON.stringify({ ok: true, deploymentId: `${served}-1-1` }), FAKE_RUNNING: '0', FAKE_PASSED: '1', FAKE_STATUS: 'ahead', FAKE_BLOB: 'head-blob', ...env } });
      return { status: result.status, output: readFileSync(output, 'utf8'), summary: readFileSync(summary, 'utf8'), slept: existsSync(join(bin, 'slept')) };
    };
    expect(run({})).toMatchObject({ status: 0, output: `revision=${served}\n`, summary: expect.stringContaining('source: healthz'), slept: false });
    // A deploy in flight is waited out, then its commit runs; an unreadable runs list does not hold the forecast.
    expect(run({ FAKE_RUNNING: '1', FAKE_HEALTHZ_AFTER: JSON.stringify({ ok: true, deploymentId: `${head}-2-1` }) })).toMatchObject({ status: 0, output: `revision=${head}\n`, slept: true });
    expect(run({ FAKE_RUNNING: 'fail' })).toMatchObject({ status: 0, output: `revision=${served}\n`, slept: false });
    // Changed forecast YAML runs the dispatched commit only once its own Deploy passed; `ref` set to it runs it on purpose.
    expect(run({ FAKE_BLOB: 'served-blob' })).toMatchObject({ status: 0, output: `revision=${head}\n`, summary: expect.stringContaining('source: head') });
    expect(run({ PIN: head, FAKE_BLOB: 'served-blob', FAKE_PASSED: '0' })).toMatchObject({ status: 0, output: `revision=${head}\n`, summary: expect.stringContaining('source: input') });
    expect(run({ PIN: served, FAKE_RUNNING: '1' })).toMatchObject({ status: 0, output: `revision=${served}\n`, summary: expect.stringContaining('source: input'), slept: false });
    for (const env of [{ PIN: served, FAKE_STATUS: 'diverged' }, { PIN: served, FAKE_STATUS: 'fail' }, { FAKE_STATUS: 'behind' }, { PIN: served, FAKE_BLOB: 'served-blob' },
      { PIN: 'main' }, { FAKE_HEALTHZ: JSON.stringify({ ok: true, deploymentId: 'local' }) },
      { FAKE_BLOB: 'served-blob', FAKE_PASSED: '0' }, { FAKE_BLOB: 'served-blob', FAKE_PASSED: 'fail' }] as Record<string, string>[]) {
      expect(run(env), JSON.stringify(env)).toMatchObject({ status: 1, output: '' });
    }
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
    // Only the revision step and the publisher call gh (served commit; resume download, current-main check).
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
