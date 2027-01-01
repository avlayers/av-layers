// Workflow invariants actionlint cannot see: ordering, locks, credential isolation, the resume path and the env each operation reads.
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { useTempDirs } from '~tests/temp-dirs.js';
import { join, matchesGlob } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { DEFAULT_MODEL, getProduct } from '@av/contracts/models';
import { splitGribCachePath } from '../apps/batch/src/split-grib/acquire.js';
import { splitGribFieldUrl } from '../apps/batch/src/split-grib/fields.js';
import { splitSource } from '../apps/batch/src/split-grib/source.js';
import { OPERATION_ENV, parseWorkflowEnv, type Operation } from './workflow-env.js';

const temp = useTempDirs();

const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('expected object');
  return value as Record<string, unknown>;
};
const list = (value: unknown): unknown[] => {
  if (!Array.isArray(value)) throw new Error('expected array');
  return value;
};
const dir = new URL('../.github/workflows/', import.meta.url);
const files = readdirSync(dir).filter(name => name.endsWith('.yml'));
const workflows = new Map(files.map(name => [name, record(parseYaml(readFileSync(new URL(name, dir), 'utf8')))]));
const workflow = (name: string) => workflows.get(name)!;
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

  it('checks the proposed merge on hosted runners even when the group has no PR metadata', () => {
    const { on, jobs, permissions } = workflow('ci.yml');
    expect(on).toMatchObject({ pull_request: null, merge_group: null });
    expect(permissions).toEqual({ contents: 'read' });
    for (const name of ['foundation', 'packs', 'integration']) {
      const job = record(record(jobs)[name]);
      expect(job['runs-on']).toContain("github.event_name == 'merge_group' && 'ubuntu-24.04'");
      const checkout = steps(job).find(step => String(step.uses).startsWith('actions/checkout@'));
      expect(checkout?.with).toMatchObject({ ref: '${{ github.sha }}', 'persist-credentials': false });
    }
    const webJob = record(record(workflow('web.yml').jobs).web);
    expect(webJob['runs-on']).toBe('ubuntu-24.04');
    const webCheckout = steps(webJob).find(step => String(step.uses).startsWith('actions/checkout@'));
    expect(webCheckout?.with).toMatchObject({ ref: '${{ github.sha }}', 'persist-credentials': false });
  });

  it('gates deploy on every CI job, smokes included', () => {
    const deploy = record(workflow('deploy.yml').jobs);
    expect(record(deploy.verify).uses).toBe('./.github/workflows/ci.yml');
    expect(record(deploy.deploy).needs).toBe('verify');
    // operations.ts deploys a green commit that main moved past; one run at a time keeps production moving forward.
    expect(workflow('deploy.yml').concurrency).toEqual({ group: "deploy-${{ inputs.environment || 'production' }}", 'cancel-in-progress': false });
    const ci = record(workflow('ci.yml').jobs);
    expect(ci.web).toEqual({ uses: './.github/workflows/web.yml' });
    expect(ci.verify).toMatchObject({ needs: ['foundation', 'web'], if: 'always()' });
    expect(steps(ci.verify)[0]?.run).toBe('test "${{ needs.foundation.result }}" = success && test "${{ needs.web.result }}" = success');
    expect(ci.foundation).toMatchObject({ strategy: { matrix: { check: ['verify:static', 'test:unit --shard=1/2', 'test:unit --shard=2/2'] } } });
    expect(steps(ci.foundation).some(step => step.run === 'pnpm ${{ matrix.check }}')).toBe(true);
    expect(steps(ci.integration).some(step => step.run === 'pnpm test:integration')).toBe(true);
    expect(ci.smoke).toMatchObject({ needs: 'packs', if: 'always()' });
    expect(steps(ci.smoke)[0]?.run).toBe('test "${{ needs.packs.result }}" = success');
    expect(ci.packs).toMatchObject({ strategy: { matrix: { group: ['shell', 'area'] } } });
    const runs = [...steps(ci.packs), ...steps(ci.integration)].map(step => step.run).join('\n');
    for (const command of ['smoke:packs --group shell', 'smoke:packs --group area', 'smoke:resume --wind --scrub']) {
      expect(runs).toContain('pnpm ' + command);
    }
  });

  it('tests v2 as it ships and gates CI on it without gating on Web, live (docs/swap.md)', () => {
    const envOf = (file: string, job: string, command: string) => {
      const { env, jobs } = workflow(file);
      const step = steps(record(jobs)[job]).find(({ run }) => run === command);
      return { ...record(env ?? {}), ...record(step?.env ?? {}) };
    };
    const command = 'pnpm ${{ matrix.check }}';
    const web = workflow('web.yml');
    expect(Object.keys(record(web.on))).toEqual(['workflow_call', 'workflow_dispatch']);
    expect(web.concurrency).toEqual({
      group: 'web-${{ github.workflow }}-${{ github.ref }}',
      'cancel-in-progress': false
    });
    expect(record(web.jobs).web).toMatchObject({ strategy: { matrix: { check: ['test:web', 'verify:alps', 'smoke:screens', 'smoke:web'] } } });
    const ciBuildEnv = envOf('ci.yml', 'foundation', command);
    expect(ciBuildEnv.AV_BUNDLE_WARN).toBe("${{ github.event_name == 'push' && github.ref == 'refs/heads/main' && '1' || '' }}");
    expect(envOf('web.yml', 'web', command)).toEqual(ciBuildEnv);
    const callersOf = (target: string) => files.filter(name => Object.values(record(workflow(name).jobs)).some(job => record(job).uses === target));
    expect(callersOf('./.github/workflows/web.yml')).toEqual(['ci.yml']);
    expect(callersOf('./.github/workflows/web-live.yml')).toEqual([]);
  });

  it('closes the deploy-failure issue only on a run that released and passed its /healthz check', () => {
    const deployFile = workflow('deploy.yml'), jobs = record(deployFile.jobs), deploy = record(jobs.deploy), alert = record(jobs.alert);
    expect(record(record(record(deployFile.on).workflow_dispatch).inputs).repair).toMatchObject({ type: 'boolean', default: false });
    expect(record(deploy.env).REPAIR).toBe('${{ inputs.repair || false }}');
    const release = steps(deploy).find(step => step.run === 'pnpm operations deploy')!;
    expect(release.id).toBe('release');
    expect(record(release.env)).toMatchObject({
      CLOUDFLARE_API_TOKEN: '${{ secrets.CLOUDFLARE_API_TOKEN }}',
      MAPBOX_ACCESS_TOKEN: '${{ secrets.MAPBOX_ACCESS_TOKEN }}',
      MAPTILER_API_KEY: '${{ secrets.MAPTILER_API_KEY }}',
      LINZ_API_KEY: '${{ secrets.LINZ_API_KEY }}'
    });
    expect(record(deploy.outputs).deployed).toBe('${{ steps.release.outputs.deployed }}');
    expect(record(deploy.outputs).v2_missing).toBe('${{ steps.release.outputs.v2_missing }}');
    expect(record(alert.env).FAILED).toBe("${{ contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled') }}");
    expect(record(alert.env).SUCCEEDED).toBe("${{ needs.verify.result == 'success' && needs.deploy.result == 'success' && needs.deploy.outputs.deployed == 'true' }}");
  });

  it('pins every uv --with package to one version', () => {
    const text = files.map(name => readFileSync(new URL(name, dir), 'utf8')).join('\n');
    const specs = [...text.matchAll(/\buv run\b.*$/gm)].flatMap(([line]) => [...line.matchAll(/--with (\S+)/g)].map(match => match[1]!));
    expect(specs.length).toBeGreaterThan(0);
    for (const spec of specs) expect(spec).toMatch(/^[\w.-]+==[\w.]+$/);
  });

  it('emits airspace release manifests, verifies their digests in deploy, and keeps shrink acceptance manual', () => {
    const airspaceFile = workflow('airspace.yml');
    const autoPublishFrom = String(record(airspaceFile.env).AUTO_PUBLISH_FROM);
    expect(autoPublishFrom).toBe('2027-01-04');
    expect(readFileSync(new URL('../docs/operations.md', import.meta.url), 'utf8')).toContain(`From ${autoPublishFrom} it publishes them itself.`);
    expect(record(record(record(airspaceFile.on).workflow_dispatch).inputs)['accept-shrink']).toMatchObject({ type: 'boolean', default: false });
    const airspace = steps(record(airspaceFile.jobs).refresh);
    const manifestRun = String(airspace.find(step => step.name === 'Write the release manifest')?.run);
    expect(manifestRun).toContain('node --import tsx scripts/airspace-release.ts manifest');
    expect(manifestRun).toContain('manifest-v$format.json');
    expect(String(airspace.find(step => step.name === 'Release')?.run)).toContain('manifest-v$format.json');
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
    // Forecast and cleanup have separate queues, sharing only the storage lock. Rollback and report run independently.
    const queue = (group: string) => ({ group, 'cancel-in-progress': false });
    expect(lock).toEqual(queue('forecast-${{ needs.select.outputs.environment }}-${{ matrix.model }}'));
    expect(modelWorkflow.concurrency).toEqual(queue('forecast-storage-${{ inputs.environment }}-${{ inputs.model }}'));
    expect(maintenanceWorkflow.concurrency).toEqual(queue("${{ inputs.action }}-${{ inputs.environment || 'production' }}-${{ inputs.model }}"));
    expect(maintainJob.concurrency).toEqual(queue("${{ inputs.action == 'cleanup' && format('forecast-storage-{0}-{1}', inputs.environment || 'production', inputs.model) || format('{0}-run-{1}-{2}', inputs.action, inputs.environment || 'production', inputs.model) }}"));
    // Forecast workflow always enables numeric wind map-data now that lift rasters are retired.
    expect(record(caller.with)['wind-data']).toBe(true);
    expect(record(modelWorkflow.env).AV_NUMERIC_WIND).toBe("${{ inputs['wind-data'] }}");
  });

  it('scopes publication credentials to the selected environment and to the steps that use them', () => {
    const jobs = record(workflow('forecast-model.yml').jobs);
    const stepSecret = (job: unknown, run: string) => record(steps(job).find(step => step.run === run)!.env).R2_SECRET_ACCESS_KEY;
    for (const [name, run] of [['prepare', 'pnpm operations forecast-terrain'], ['prepare', 'pnpm operations forecast-plan'], ['xc', 'pnpm operations forecast-xc'], ['build-publish', 'pnpm operations forecast']]) {
      expect(record(jobs[name]).environment).toBe('${{ inputs.environment }}');
      expect(stepSecret(jobs[name], run)).toBe('${{ secrets.R2_SECRET_ACCESS_KEY }}');
    }
    const copy = record(record(workflow('forecast-series.yml').jobs).copy);
    expect(copy.environment).toBe('${{ matrix.build.environment }}');
    expect(stepSecret(copy, 'pnpm operations "$WRITER"')).toBe('${{ secrets.R2_SECRET_ACCESS_KEY }}');
    const maintenance = record(record(workflow('maintenance.yml').jobs).maintain);
    expect(maintenance.environment).toBe("${{ inputs.environment || 'production' }}");
    expect(stepSecret(maintenance, 'pnpm operations maintenance')).toBe('${{ secrets.R2_SECRET_ACCESS_KEY }}');
  });

  it('keeps secrets out of workflow and job env, so checkout and dependency installation never see them', () => {
    for (const [name, file] of workflows) {
      const scopes = [file.env, ...Object.values(record(file.jobs)).map(job => record(job).env)];
      for (const env of scopes) for (const [key, value] of Object.entries(env ? record(env) : {})) expect(String(value), `${name} ${key}`).not.toMatch(/secrets\s*[.[]/);
    }
  });

  it('keeps a token with write access out of the env of every job that installs packages', () => {
    // Unset permissions get the repository default, which may write.
    const writes = (permissions: unknown) => permissions === undefined || permissions === 'write-all' || (!!permissions && typeof permissions === 'object' && Object.values(permissions).includes('write'));
    for (const [name, file] of workflows) for (const [id, value] of Object.entries(record(file.jobs))) {
      const job = record(value);
      if (!job.steps || !writes(job.permissions ?? file.permissions) || !steps(job).some(step => step.uses === './.github/actions/setup')) continue;
      for (const [key, token] of Object.entries({ ...record(file.env ?? {}), ...record(job.env ?? {}) })) expect(String(token), `${name} ${id} ${key}`).not.toMatch(/github\.token/);
    }
  });

  it('writes the XC files beside publication, which never waits for them, under the lock of the writer that prunes', () => {
    const jobs = record(workflow('forecast-model.yml').jobs), xc = record(jobs.xc);
    expect(xc).toMatchObject({ needs: ['prepare', 'shard'], 'continue-on-error': true, permissions: { contents: 'read' } });
    // A job past its own limit is cancelled, and av-clock reports a cancelled run as a failed forecast.
    expect(Number(steps(xc).find(step => step.run === 'pnpm operations forecast-xc')!['timeout-minutes'])).toBeLessThan(Number(xc['timeout-minutes']));
    expect(record(jobs['build-publish']).needs).toEqual(['prepare', 'shard']);
    const lock = (value: string, environment: string, model: string) => value.replace(environment, 'E').replace(model, 'M');
    const copy = record(record(workflow('forecast-series.yml').jobs).copy);
    expect(xc.concurrency).toEqual({ group: 'xc-file-${{ inputs.environment }}-${{ inputs.model }}', 'cancel-in-progress': false });
    expect(lock(String(record(copy.concurrency).group).replace('${{ matrix.writer.command }}', 'xc-file'), '${{ matrix.build.environment }}', '${{ matrix.build.model }}'))
      .toBe(lock(String(record(xc.concurrency).group), '${{ inputs.environment }}', '${{ inputs.model }}'));
    expect(steps(xc)[0]).toMatchObject({ with: { ref: '${{ needs.prepare.outputs.revision }}', 'persist-credentials': false } });
    expect(steps(xc).findIndex(step => String(step.run).includes('airspace-release.ts fetch')))
      .toBeLessThan(steps(xc).findIndex(step => step.run === 'pnpm operations forecast-xc'));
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
    const series = workflow('forecast-series.yml'), jobs = record(series.jobs);
    expect(record(series.on).workflow_run).toEqual({ workflows: ['Forecast'], types: ['completed'] });
    const copy = record(jobs.copy);
    expect(Object.keys(jobs)).toEqual(['discover', 'copy']);
    expect(copy.needs).toBe('discover');
    expect(copy.if).toBe("${{ needs.discover.result == 'success' && needs.discover.outputs.count != '0' }}");
    expect(copy.strategy).toEqual({
      'fail-fast': false,
      matrix: {
        build: '${{ fromJSON(needs.discover.outputs.matrix).include }}',
        writer: [
          { command: 'forecast-series', label: 'Series copy', timeout: 45 },
          { command: 'launch-file', label: 'Launch file', timeout: 90 },
          { command: 'xc-file', label: 'XC file', timeout: 30 }
        ]
      }
    });
    expect(copy.name).toBe('${{ matrix.writer.label }} ${{ matrix.build.model }}');
    expect(copy['timeout-minutes']).toBe('${{ matrix.writer.timeout }}');
    expect(copy.concurrency).toEqual({
      group: '${{ matrix.writer.command }}-${{ matrix.build.environment }}-${{ matrix.build.model }}', 'cancel-in-progress': false
    });
    expect(copy.env).toEqual({
      TARGET_ENV: '${{ matrix.build.environment }}', MODEL: '${{ matrix.build.model }}',
      SERIES_BUILD_ID: '${{ matrix.build.buildId }}', RESUME_RUN_ID: ''
    });
    expect(copy.permissions).toEqual({ contents: 'read' });
    const copySteps = steps(copy);
    expect(copySteps).toHaveLength(4);
    expect(copySteps[0]).toMatchObject({ uses: expect.stringMatching(/^actions\/checkout@/), with: { ref: '${{ github.sha }}', 'persist-credentials': false } });
    expect(copySteps[1]).toEqual({ uses: './.github/actions/setup' });
    expect(copySteps[2]).toMatchObject({ if: "matrix.writer.command == 'xc-file'", env: { GH_TOKEN: '${{ github.token }}' }, run: expect.stringContaining('airspace-release.ts fetch') });
    expect(copySteps[3]).toMatchObject({ run: 'pnpm operations "$WRITER"', env: { WRITER: '${{ matrix.writer.command }}' } });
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

  it('carries every constant the plan stages to the shards in the plan artifact', () => {
    const plan = steps(record(workflow('forecast-model.yml').jobs).prepare).find(step => step.name === 'Share immutable build plan')!;
    const paths = String(record(plan.with).path).split('\n').map(line => line.trim()).filter(Boolean);
    const cycle = '2026-12-31T00:00:00Z';
    for (const model of ['hrdps', 'icon', 'icon-eu', 'icon-ch1', 'icon-ch2']) {
      const source = splitSource(getProduct(model)!), native = source.upstream.nativeGrid;
      const urls = [splitGribFieldUrl(source, source.fields.staticTerrain, cycle, { hour: 0 }),
        ...native ? [native.latitude.field, native.longitude.field].map(field => splitGribFieldUrl(source, field, cycle, { hour: 0 })) : [],
        ...source.fields.halfLevelHeight ? source.halfLevels.map(level => splitGribFieldUrl(source, source.fields.halfLevelHeight!, cycle, { level })) : []];
      for (const url of urls) expect(paths.some(path => matchesGlob(splitGribCachePath('output/source', url), path)), `${model} ${url}`).toBe(true);
    }
  });

  it('runs plan, shards and publish at the served commit when it is on main and its forecast YAML matches HEAD', async () => {
    const jobs = record(workflow('forecast-model.yml').jobs), prepare = record(jobs.prepare);
    const resolve = steps(prepare)[0]!, checkout = (job: unknown) => record(steps(job).find(step => String(step.uses).startsWith('actions/checkout@'))!.with).ref;
    expect(resolve).toMatchObject({ id: 'revision', env: { GH_TOKEN: '${{ github.token }}', PIN: '${{ inputs.ref }}' } });
    expect(String(resolve.run)).not.toContain('${{');
    expect(record(prepare.outputs).revision).toBe('${{ steps.revision.outputs.revision }}');
    expect(checkout(prepare)).toBe('${{ steps.revision.outputs.revision }}');
    expect(checkout(jobs.shard)).toBe('${{ needs.prepare.outputs.revision }}');
    expect(checkout(jobs['build-publish'])).toBe("${{ inputs['resume-run-id'] && github.sha || needs.prepare.outputs.revision }}");
    expect(record(record(record(workflow('forecast.yml').jobs).forecast).with).ref).toBe("${{ inputs.ref || '' }}");

    const served = 'b'.repeat(40), head = 'a'.repeat(40), site = 'c'.repeat(40), bin = await temp.dir();
    // Fakes: curl returns FAKE_HEALTHZ (FAKE_HEALTHZ_AFTER once `sleep` ran) for /healthz and FAKE_SITE for the site; gh answers GITHUB_SHA's passed push deploys with
    // FAKE_PASSED, deploy runs in flight with FAKE_RUNNING (0 once `sleep` ran), compare with FAKE_STATUS and contents with
    // FAKE_BLOB, or `head-blob` at GITHUB_SHA.
    writeFileSync(join(bin, 'sleep'), `#!/bin/sh\necho >> ${join(bin, 'slept')}\n`);
    writeFileSync(join(bin, 'curl'), `#!/bin/sh\ncase "$*" in *healthz*) [ -e ${join(bin, 'slept')} ] && printf %s "$FAKE_HEALTHZ_AFTER" || printf %s "$FAKE_HEALTHZ";; *) printf %s "$FAKE_SITE";; esac\n`);
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncase "$2" in */deploy.yml/runs?head_sha=${head}\\&branch=main\\&event=push) [ "$FAKE_PASSED" = fail ] && exit 1; echo "$FAKE_PASSED";;
  */deploy.yml/runs*) [ "$FAKE_RUNNING" = fail ] && exit 1; [ -e ${join(bin, 'slept')} ] && echo 0 || echo "$FAKE_RUNNING";;
  */compare/*...${site}) echo "$FAKE_SITE_STATUS";; */compare/*) [ "$FAKE_STATUS" = fail ] && exit 1; echo "$FAKE_STATUS";; *ref=${head}) echo head-blob;; *) echo "$FAKE_BLOB";; esac\n`);
    for (const name of ['sleep', 'curl', 'gh']) chmodSync(join(bin, name), 0o755);
    const run = (env: Record<string, string>) => {
      const output = join(bin, 'output'), summary = join(bin, 'summary');
      writeFileSync(output, ''); writeFileSync(summary, ''); rmSync(join(bin, 'slept'), { force: true });
      const result = spawnSync('bash', ['-c', String(resolve.run)], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, API_BASE_URL: 'https://api.example/', PAGES_PROJECT_NAME: 'pages',
        GITHUB_REPOSITORY: 'owner/repo', GITHUB_SHA: head, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, PIN: '',
        FAKE_HEALTHZ: JSON.stringify({ ok: true, deploymentId: `${served}-1-1` }), FAKE_RUNNING: '0', FAKE_PASSED: '1', FAKE_STATUS: 'ahead', FAKE_BLOB: 'head-blob', FAKE_SITE: '', FAKE_SITE_STATUS: 'ahead', ...env } });
      return { status: result.status, output: readFileSync(output, 'utf8'), summary: readFileSync(summary, 'utf8'), slept: existsSync(join(bin, 'slept')) };
    };
    expect(run({})).toMatchObject({ status: 0, output: `revision=${served}\n`, summary: expect.stringContaining('source: healthz'), slept: false });
    // A deploy in flight is waited out, then its commit runs; an unreadable runs list does not hold the forecast.
    expect(run({ FAKE_RUNNING: '1', FAKE_HEALTHZ_AFTER: JSON.stringify({ ok: true, deploymentId: `${head}-2-1` }) })).toMatchObject({ status: 0, output: `revision=${head}\n`, slept: true });
    expect(run({ FAKE_RUNNING: 'fail' })).toMatchObject({ status: 0, output: `revision=${served}\n`, slept: false });
    // The site's marker wins when it is later than the API's; an earlier one, or none, leaves the API's.
    const marker = `<meta name="build-deployment" content="${site}-3-1">`;
    expect(run({ FAKE_SITE: marker })).toMatchObject({ status: 0, output: `revision=${site}\n`, summary: expect.stringContaining('source: site') });
    expect(run({ FAKE_SITE: marker, FAKE_SITE_STATUS: 'behind' })).toMatchObject({ status: 0, output: `revision=${served}\n`, summary: expect.stringContaining('source: healthz') });
    expect(run({ FAKE_SITE: marker, FAKE_SITE_STATUS: 'diverged' })).toMatchObject({ status: 1, output: '' });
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
      '${{ inputs.repair || false }}': flag,
      "${{ inputs.cycle || '' }}": '', "${{ inputs['allow-same-cycle'] || false }}": flag, "${{ inputs['resume-run-id'] || '' }}": resume,
      "${{ inputs['retain-full-artifacts'] || false }}": flag, "${{ inputs['wind-data'] }}": flag,
      '${{ inputs.action }}': build ? 'rollback' : 'cleanup', "${{ inputs['build-id'] }}": build, '${{ matrix.shard.id }}': '0',
      '${{ matrix.build.environment }}': environment, '${{ matrix.build.model }}': DEFAULT_MODEL, '${{ matrix.build.buildId }}': build,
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
          const literal = /^pnpm operations ([\w-]+)$/.exec(String(step.run))?.[1];
          const operations = step.run === 'pnpm operations "$WRITER"'
            ? list(record(record(job.strategy).matrix).writer).map(writer => record(writer).command)
            : literal ? [literal] : [];
          for (const operation of operations as Operation[]) {
            const env = { ...record(file.env ?? {}), ...record(job.env ?? {}), ...record(step.env ?? {}) };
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
    }
    expect([...checked].sort()).toEqual(Object.keys(OPERATION_ENV).sort());
  });

  it('tracks one open issue per fault across deploy.yml and health.yml', async () => {
    const health = workflow('health.yml'), jobs = record(health.jobs);
    expect(health.permissions).toEqual({ contents: 'read' });
    expect(health.concurrency).toEqual({ group: "health-${{ inputs.environment || 'production' }}", 'cancel-in-progress': false });
    expect(record(record(record(health.on).workflow_dispatch).inputs).origin).toMatchObject({ type: 'string', default: '', required: false });
    expect(Object.keys(jobs)).toEqual(['check', 'site', 'alert']);
    expect(record(jobs.check).permissions).toBeUndefined();
    expect(record(jobs.site).permissions).toBeUndefined();
    expect(record(jobs.alert).permissions).toEqual({ contents: 'read', issues: 'write' });
    expect(record(jobs.alert).needs).toEqual(['check', 'site']);
    expect(record(jobs.alert).if).toBe("${{ always() && github.ref == 'refs/heads/main' && (inputs.environment || 'production') == 'production' && !inputs.origin }}");
    expect(record(record(jobs.alert).env).CHECK_FAILED).toBe("${{ needs.check.result == 'failure' || needs.check.result == 'cancelled' }}");
    expect(record(record(jobs.alert).env).SITE_FAILED).toBe("${{ needs.site.result == 'failure' || needs.site.result == 'cancelled' }}");
    expect(steps(jobs.site).some(step => step.run === 'node --import tsx scripts/check-shell.ts')).toBe(true);
    const healthAlertRun = steps(jobs.alert).map(step => String(step.run ?? '')).join('\n');
    expect(healthAlertRun).toContain("bash scripts/track-issue.sh 'fix(api-ops): production check failing'");
    expect(healthAlertRun).toContain("bash scripts/track-issue.sh 'fix(api-ops): forecast model stale'");
    const deployAlertRun = steps(record(workflow('deploy.yml').jobs).alert).map(step => String(step.run ?? '')).join('\n');
    expect(deployAlertRun).toContain("bash scripts/track-issue.sh 'fix(api-ops): main deploy failing'");

    const bin = await temp.dir(), log = join(bin, 'gh.log');
    writeFileSync(join(bin, 'gh'), [
      '#!/bin/sh',
      `printf '%s\\n' "$*" >> ${log}`,
      'case "$*" in',
      '  *"issues?state=open"*) printf %s "$FAKE_ISSUES" ;;',
      '  *"repos/owner/repo/issues -f title="*) echo 42 ;;',
      'esac'
    ].join('\n') + '\n');
    chmodSync(join(bin, 'gh'), 0o755);
    const script = new URL('./track-issue.sh', import.meta.url).pathname;
    const call = (args: string[], openIssues: unknown[]) => {
      writeFileSync(log, '');
      const result = spawnSync('bash', [script, ...args], {
        encoding: 'utf8',
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          GITHUB_REPOSITORY: 'owner/repo',
          ACTOR: 'jdorrance',
          FAKE_ISSUES: JSON.stringify(openIssues)
        }
      });
      return { status: result.status, stderr: result.stderr, calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) };
    };
    const title = 'fix(api-ops): production check failing';
    // First fault opens one issue and assigns it.
    const opened = call([title, 'Site failed: https://run/1', 'false', 'Passed: https://run/1', 'Closes on the next green check.'], []);
    expect(opened.status).toBe(0);
    expect(opened.calls).toEqual([
      'api repos/owner/repo/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100',
      `api repos/owner/repo/issues -f title=${title} -f body=Site failed: https://run/1. Closes on the next green check. --jq .number`,
      'api repos/owner/repo/issues/42/assignees -f assignees[]=jdorrance --silent'
    ]);
    // Second fault comments on the existing issue without opening another.
    const commented = call([title, 'Site failed: https://run/2', 'false', 'Passed: https://run/2'], [{ number: 42, title }]);
    expect(commented.status).toBe(0);
    expect(commented.calls).toEqual([
      'api repos/owner/repo/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100',
      'api repos/owner/repo/issues/42/comments -f body=Site failed: https://run/2 --silent'
    ]);
    // Unproven run leaves the open issue alone.
    const unproven = call([title, '', 'false', 'Passed: https://run/3'], [{ number: 42, title }]);
    expect(unproven.status).toBe(0);
    expect(unproven.calls).toEqual(['api repos/owner/repo/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100']);
    // Green run comments and closes the open issue.
    const closed = call([title, '', 'true', 'Passed: https://run/4'], [{ number: 42, title }]);
    expect(closed.status).toBe(0);
    expect(closed.calls).toEqual([
      'api repos/owner/repo/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100',
      'api repos/owner/repo/issues/42/comments -f body=Passed: https://run/4 --silent',
      'api -X PATCH repos/owner/repo/issues/42 -f state=closed -f state_reason=completed --silent'
    ]);
  });
});
