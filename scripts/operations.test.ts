import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { useTempDirs } from '~tests/temp-dirs.js';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_MODEL, MODEL_IDS } from '@av/contracts/models';
import { seriesWorkflowAuthority, workflowAuthority } from '../apps/batch/src/authority.js';
import { MAX_FORECAST_SHARDS } from '@av/contracts';
import * as maintenance from '../apps/batch/src/maintenance.js';
import * as publication from '../apps/batch/src/publication.js';
import * as storage from '../apps/batch/src/storage.js';
import { fixtureManifestV5 } from '~tests/forecast-fixture.js';
import { probeCandidate } from './candidate-probe.js';
import { ServingSlow, verifyPublishedForecast, watchPagesAssets } from './smoke-api.js';
import { readBuildPlan } from '../apps/batch/src/parallel.js';
import { readLocalFile } from '../apps/batch/src/local-file.js';
import { assertBuildBucketLock, r2ShardStorage, sealShardCredentials } from '../apps/batch/src/storage.js';
import { uploadForecastControlPlan } from './forecast-control.js';
import { writePlannedXcFile, writeXcFile } from './xc-file.js';
import { assertCurrentMain, isCurrentMain, planForecast, runForecastShard, servesRevision } from './publication-workflow.js';
import { ANALYTICS_ENV } from './analytics.js';
import { apiCode, assertNoLocalApi, ASSETS_MANIFEST_PATH, newestVersion, deployPair, deployApi, deployMcp, isAirspaceLive, liveWorker, mcpOrigin, PAGES_MAX_FILES, pagesBuildEnv, parsePagesDeployUrl, readPriorPage, RETAINED_ASSET_RELEASES, stageRetainedAssets, tilesOrigin, withTilesSecrets, type LiveWorker, forecastPlanReport, deploymentMarker, PAGES_VERIFICATION_PATHS, pagesVerificationUrls, verifyPagesRevision, validateOperationInputs, loadWranglerConfig, validateCiEnvironment, validatePublicationEnvironment, validateShardEnvironment, verifyPagesProduction, runOperation, type WranglerConfig } from './operations';

const temp = useTempDirs();

vi.mock('../apps/batch/src/parallel.js', async importOriginal => ({ ...await importOriginal<typeof import('../apps/batch/src/parallel.js')>(), readBuildPlan: vi.fn() }));
vi.mock('node:fs/promises', async importOriginal => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return { ...original, writeFile: vi.fn(original.writeFile) };
});
vi.mock('../apps/batch/src/local-file.js', async importOriginal => {
  const original = await importOriginal<typeof import('../apps/batch/src/local-file.js')>();
  return { ...original, readLocalFile: vi.fn(original.readLocalFile) };
});
vi.mock('../apps/batch/src/storage.js', async importOriginal => {
  const original = await importOriginal<typeof import('../apps/batch/src/storage.js')>();
  return { ...original, r2ShardStorage: vi.fn(original.r2ShardStorage), sealShardCredentials: vi.fn(original.sealShardCredentials), assertBuildBucketLock: vi.fn() };
});
vi.mock('./forecast-control.js', () => ({ uploadForecastControlPlan: vi.fn() }));
vi.mock('./xc-file.js', () => ({ writePlannedXcFile: vi.fn(async () => ({ status: 'written' })), writeXcFile: vi.fn(async () => ({ status: 'present' })) }));
vi.mock('./candidate-probe.js', async importOriginal => ({ ...await importOriginal<typeof import('./candidate-probe.js')>(), probeCandidate: vi.fn() }));
vi.mock('./smoke-api.js', async importOriginal => ({ ...await importOriginal<typeof import('./smoke-api.js')>(), verifyPublishedForecast: vi.fn() }));
vi.mock('./publication-workflow.js', async importOriginal => ({ ...await importOriginal<typeof import('./publication-workflow.js')>(), assertCurrentMain: vi.fn(), isCurrentMain: vi.fn(), servesRevision: vi.fn(), planForecast: vi.fn(), runForecastShard: vi.fn() }));
vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), spawn: vi.fn(() => {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
  process.nextTick(() => child.emit('close', 0));
  return child;
}) }));

const account = '0123456789abcdef0123456789abcdef', pages = 'windy-av-preview-staging';
const config: WranglerConfig = {
  staging: { name: 'windy-av-api-staging', bucket: 'windy-av-layer-staging' },
  production: { name: 'windy-av-api-production', bucket: 'windy-av-layer' }
};
const otherModel = MODEL_IDS.find(model => model !== DEFAULT_MODEL)!;
const credentialName = (model: string) => `FORECAST_${model.toUpperCase().replaceAll('-', '_')}_SHARD_CREDENTIAL_KEY`;
const namedKeys = MODEL_IDS.map(credentialName);
const parentCredentials = ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_SESSION_TOKEN', 'R2_SHARD_ACCESS_KEY_ID', 'R2_SHARD_SECRET_ACCESS_KEY', 'CLOUDFLARE_API_TOKEN', 'GH_CREDENTIAL_ISSUER_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'];
const base = { TARGET_ENV: 'staging', MODEL: DEFAULT_MODEL, CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: 'token', PAGES_PROJECT_NAME: pages, API_BASE_URL: 'https://api-staging.example.com' };
const shardPlan = () => ({ model: DEFAULT_MODEL, buildId: '20261104T190000Z-00000000-0000-4000-8000-000000000000', createdAt: new Date().toISOString(),
  deadlineAt: new Date(Date.now() + 30 * 60_000).toISOString() });
// Every variable any operation reads, valid; each test overrides what it checks.
const inputs = { ...base, R2_ACCESS_KEY_ID: 'access', R2_SECRET_ACCESS_KEY: 'secret', FORECAST_SHARD_CREDENTIAL_KEY: 'ab'.repeat(32), SHARD_ID: '0', ACTION: 'cleanup', TERRAIN_CATALOG_REF: '{}',
  GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1' };
const stubEnv = (env: Record<string, string | undefined>) => { for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value); };
const workflow = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'owner/repo', GITHUB_SHA: 'a'.repeat(40), GITHUB_REF: 'refs/heads/main', GITHUB_WORKFLOW_REF: 'owner/repo/.github/workflows/forecast.yml@refs/heads/main', GITHUB_RUN_ID: '123' };

it('requires an explicit registered model for forecast writes and maintenance', () => {
  const context = { ...workflow, TARGET_ENV: 'staging' };
  for (const MODEL of MODEL_IDS) {
    for (const command of ['forecast-terrain', 'forecast-plan', 'forecast-shard', 'forecast', 'maintenance']) {
      expect(() => validateOperationInputs(command, { ...inputs, MODEL })).not.toThrow();
    }
    expect(workflowAuthority({ ...context, MODEL })).toMatchObject({ model: MODEL, group: `forecast-staging-${MODEL}` });
  }
  for (const MODEL of [undefined, '', 'all', 'unknown', 'constructor']) {
    for (const command of ['forecast-terrain', 'forecast-plan', 'forecast-shard', 'forecast', 'maintenance']) {
      expect(() => validateOperationInputs(command, { ...inputs, MODEL })).toThrow(/MODEL|model/);
    }
    expect(() => workflowAuthority({ ...context, MODEL })).toThrow('serialized');
  }
  expect(() => validateOperationInputs('deploy', { ...inputs, MODEL: undefined })).not.toThrow();
});

it('accepts explicit operations without ceremonial confirmation and rejects ambiguous write targets', () => {
  expect(() => validateOperationInputs('deploy', inputs)).not.toThrow();
  const maintenance = { ...inputs, ACTION: 'rollback', BUILD_ID: '20261030T000000Z-00000000-0000-4000-8000-000000000000' };
  expect(() => validateOperationInputs('maintenance', maintenance)).not.toThrow();
  expect(() => validateOperationInputs('maintenance', { ...maintenance, ACTION: 'cleanup', BUILD_ID: '' })).not.toThrow();
  expect(() => validateOperationInputs('maintenance', { ...inputs, ACTION: 'report' })).not.toThrow();
  expect(() => validateOperationInputs('maintenance', { ...maintenance, ACTION: 'report', BUILD_ID: '' })).not.toThrow();
  for (const patch of [{ ACTION: 'unknown' }, { ACTION: 'cleanup' }, { ACTION: 'report' }, { MODEL: 'unknown' }, { MODEL: 'constructor' }, { TARGET_ENV: 'preview' }, { BUILD_ID: '../other' }]) expect(() => validateOperationInputs('maintenance', { ...maintenance, ...patch })).toThrow();
  expect(() => validateOperationInputs('forecast', { ...inputs, RESUME_RUN_ID: '123' })).not.toThrow();
  expect(() => validateOperationInputs('forecast', { ...inputs, RESUME_RUN_ID: '123; command' })).toThrow();
  expect(() => validateOperationInputs('bootstrap', inputs)).toThrow('Usage');
});

it('admits explicit forecast commands and bounded worker identities', () => {
  for (const command of ['forecast-terrain', 'forecast-plan', 'forecast-xc', 'forecast', 'forecast-series']) expect(() => validateOperationInputs(command, inputs)).not.toThrow();
  for (const SHARD_ID of ['0', '1', '11', '12', String(MAX_FORECAST_SHARDS - 1)]) expect(() => validateOperationInputs('forecast-shard', { ...inputs, SHARD_ID })).not.toThrow();
  for (const SHARD_ID of ['', '-1', String(MAX_FORECAST_SHARDS), '0.5', '01', '1; command']) expect(() => validateOperationInputs('forecast-shard', { ...inputs, SHARD_ID })).toThrow('SHARD_ID');
  for (const command of ['forecast-terrain', 'forecast-plan', 'forecast-shard', 'forecast-xc', 'forecast-series']) expect(() => validateOperationInputs(command, { ...inputs, RESUME_RUN_ID: '123' })).toThrow('Only forecast accepts');
});

it('treats an empty input as absent and admits only true or false for flags', () => {
  for (const value of ['', undefined, 'true', 'false']) expect(() => validateOperationInputs('forecast-plan', { ...inputs, CYCLE: '', ALLOW_SAME_CYCLE: value, AV_NUMERIC_WIND: value })).not.toThrow();
  for (const value of ['1', 'TRUE', 'yes']) expect(() => validateOperationInputs('forecast-plan', { ...inputs, AV_NUMERIC_WIND: value })).toThrow('AV_NUMERIC_WIND');
  expect(() => validateOperationInputs('maintenance', { ...inputs, BUILD_ID: '' })).not.toThrow();
  expect(() => validateOperationInputs('forecast-series', { ...inputs, SERIES_BUILD_ID: '' })).not.toThrow();
  expect(() => validateOperationInputs('forecast-series', { ...inputs, SERIES_BUILD_ID: '20261030T000000Z-00000000-0000-4000-8000-000000000000' })).not.toThrow();
  expect(() => validateOperationInputs('forecast-series', { ...inputs, SERIES_BUILD_ID: '../other' })).toThrow('SERIES_BUILD_ID');
});

it('reports every invalid variable at once, one line each', () => {
  expect(() => validateOperationInputs('forecast', { ...inputs, TARGET_ENV: 'preview', R2_ACCESS_KEY_ID: '', GITHUB_RUN_ID: '0' }))
    .toThrow(/^TARGET_ENV: .+\nR2_ACCESS_KEY_ID: missing\nGITHUB_RUN_ID: Must be a positive integer$/);
  expect(() => validateOperationInputs('forecast-plan', { ...inputs, CLOUDFLARE_API_TOKEN: undefined, TERRAIN_CATALOG_REF: '' }))
    .toThrow(/^TERRAIN_CATALOG_REF: missing\nCLOUDFLARE_API_TOKEN: missing$/);
});

it.each([['workflow_dispatch', 'production'], ['push', 'staging']])('fails a %s deploy of %s that main has moved past', async (event, target) => {
  stubEnv({ ...inputs, GITHUB_EVENT_NAME: event, TARGET_ENV: target });
  vi.mocked(isCurrentMain).mockReset().mockResolvedValue(false);
  vi.mocked(spawn).mockClear();
  try {
    await expect(runOperation('deploy')).rejects.toThrow('superseded');
    expect(spawn).not.toHaveBeenCalled();
  } finally { vi.unstubAllEnvs(); vi.mocked(isCurrentMain).mockReset(); }
});

const served = 'b'.repeat(40);
it.each([
  ['skips', 'this or a later commit', true], ['releases', 'an earlier commit', false]
])('%s a push deploy of production that main has moved past when production serves %s', async (outcome, _, later) => {
  stubEnv({ ...inputs, GITHUB_EVENT_NAME: 'push', TARGET_ENV: 'production' });
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.mocked(isCurrentMain).mockReset().mockResolvedValue(false);
  vi.mocked(servesRevision).mockReset().mockResolvedValue(later);
  const fetch = vi.fn(async (_url: URL) => Response.json({ ok: true, deploymentId: `${served}-9-1` })); vi.stubGlobal('fetch', fetch);
  // The release's first step (retained-writer admission) fails, so a deploy that went ahead stops there.
  vi.mocked(spawn).mockClear();
  if (!later) vi.mocked(spawn).mockImplementationOnce(() => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
    process.nextTick(() => child.emit('close', 1));
    return child as unknown as ReturnType<typeof spawn>;
  });
  try {
    if (later) await expect(runOperation('deploy')).resolves.toBeUndefined();
    else await expect(runOperation('deploy')).rejects.toThrow('exited 1');
    expect(String(fetch.mock.calls[0]![0])).toBe(`${inputs.API_BASE_URL}/healthz`);
    expect(servesRevision).toHaveBeenCalledWith(served);
    // Once the API's commit includes this one, the site is not read.
    if (later) expect(fetch).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.some(([line]) => String(line).startsWith(`::notice::Deploy skipped: production already serves ${served}`))).toBe(later);
    expect(vi.mocked(spawn).mock.calls.length).toBe(later ? 0 : 1);
  } finally { vi.unstubAllEnvs(); vi.unstubAllGlobals(); log.mockRestore(); vi.mocked(isCurrentMain).mockReset(); vi.mocked(servesRevision).mockReset(); }
});

it.each([
  ['skips', 'only the site serves a later commit', 'site', true],
  ['releases', 'the site is behind the API', 'behind', false],
  ['releases', 'the site cannot be read', 'unreadable', false]
])('%s a push deploy that main has moved past when %s', async (_, __, kind, skip) => {
  stubEnv({ ...inputs, GITHUB_EVENT_NAME: 'push', TARGET_ENV: 'production' });
  const log = vi.spyOn(console, 'log').mockImplementation(() => {}), site = 'c'.repeat(40);
  vi.mocked(isCurrentMain).mockReset().mockResolvedValue(false);
  vi.mocked(servesRevision).mockReset().mockImplementation(async commit => kind === 'site' && commit === site);
  vi.stubGlobal('fetch', vi.fn(async (url: URL | string) => String(url).endsWith('/healthz')
    ? Response.json({ ok: true, deploymentId: `${served}-9-1` })
    : kind === 'unreadable' ? new Response(null, { status: 503 }) : new Response(`<meta name="build-deployment" content="${site}-10-1">`)));
  vi.mocked(spawn).mockClear();
  // The release's first step (retained-writer admission) fails, so a deploy that went ahead stops there.
  if (!skip) vi.mocked(spawn).mockImplementationOnce(() => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
    process.nextTick(() => child.emit('close', 1));
    return child as unknown as ReturnType<typeof spawn>;
  });
  try {
    if (skip) await expect(runOperation('deploy')).resolves.toBeUndefined();
    else await expect(runOperation('deploy')).rejects.toThrow('exited 1');
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url)).slice(0, 2)).toEqual([`${inputs.API_BASE_URL}/healthz`, `https://${inputs.PAGES_PROJECT_NAME}.pages.dev`]);
    expect(vi.mocked(servesRevision).mock.calls.map(([commit]) => commit)).toEqual(kind === 'unreadable' ? [served] : [served, site]);
    expect(log.mock.calls.some(([line]) => String(line).startsWith(`::notice::Deploy skipped: production already serves ${site}`))).toBe(skip);
  } finally { vi.unstubAllEnvs(); vi.unstubAllGlobals(); log.mockRestore(); vi.mocked(isCurrentMain).mockReset(); vi.mocked(servesRevision).mockReset(); }
});

it('fails a push deploy that main has moved past when /healthz names no commit or the order is unknown', async () => {
  stubEnv({ ...inputs, GITHUB_EVENT_NAME: 'push', TARGET_ENV: 'production' });
  vi.mocked(isCurrentMain).mockReset().mockResolvedValue(false);
  vi.mocked(spawn).mockClear();
  try {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true })));
    await expect(runOperation('deploy')).rejects.toThrow('/healthz names no served commit');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, deploymentId: `${served}-9-1` })));
    vi.mocked(servesRevision).mockReset().mockRejectedValue(new Error('Cannot order served'));
    await expect(runOperation('deploy')).rejects.toThrow('Cannot order served');
    expect(spawn).not.toHaveBeenCalled();
  } finally { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.mocked(isCurrentMain).mockReset(); vi.mocked(servesRevision).mockReset(); }
});

it('skips a push deploy that production passes while the app builds, before wrangler, and reports no release', async () => {
  const output = join(await temp.dir(), 'output');
  writeFileSync(output, '');
  stubEnv({ ...inputs, ...workflow, GITHUB_EVENT_NAME: 'push', TARGET_ENV: 'production', API_BASE_URL: 'https://api.example.com', GITHUB_OUTPUT: output });
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.mocked(isCurrentMain).mockReset().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  vi.mocked(servesRevision).mockReset().mockResolvedValue(true);
  vi.mocked(spawn).mockClear();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).endsWith('/healthz') ? Response.json({ ok: true, deploymentId: `${served}-9-1` })
    : Response.json({ success: true, result: { name: pages, production_branch: 'main', subdomain: 'windy-av-preview.pages.dev', canonical_deployment: null } })));
  try {
    await expect(runOperation('deploy')).resolves.toBeUndefined();
    const commands = vi.mocked(spawn).mock.calls.map(([, args]) => (args as string[]).join(' '));
    expect(commands.some(command => command.includes('build'))).toBe(true);
    expect(commands.some(command => command.includes('wrangler'))).toBe(false);
    expect(readFileSync(output, 'utf8')).not.toContain('deployed=true');
  } finally { vi.unstubAllEnvs(); log.mockRestore(); vi.mocked(isCurrentMain).mockReset(); vi.mocked(servesRevision).mockReset(); }
});

it.each(['forecast', 'maintenance'])(
  'requires current main before resume or maintenance: %s', async command => {
    stubEnv({ ...inputs, RESUME_RUN_ID: command === 'forecast' ? '100' : undefined });
    vi.mocked(assertCurrentMain).mockReset().mockRejectedValueOnce(new Error('superseded'));
    try {
      await expect(runOperation(command)).rejects.toThrow('superseded');
      expect(assertCurrentMain).toHaveBeenCalledOnce();
    } finally { vi.unstubAllEnvs(); vi.mocked(assertCurrentMain).mockReset(); }
  }
);

it.each(['verified', 'failed', 'missing', 'slow', 'superseded', 'skipped'])('journals rollback serving checks through the command: %s', async outcome => {
  const manifest = fixtureManifestV5(), { model, buildId, cycle, expiresAt } = manifest;
  const activation = { kind: 'rollback' as const, seq: 2, buildId, cycle, intentAt: manifest.createdAt };
  const manifestKey = `builds/${model}/${buildId}/manifest.json`;
  const pointer = { version: 1, model, latestBuildId: buildId, epoch: 1, activations: [activation], retained: [{ buildId, cycle, expiresAt, manifestKey }] };
  const dir = await temp.dir(), receiptPath = join(dir, 'maintenance.json');
  const put = vi.fn(), get = vi.fn(async (key: string) => {
    if (key === manifestKey && outcome === 'missing') return null;
    return { bytes: Buffer.from(JSON.stringify(key === manifestKey ? manifest : pointer)), etag: 'v1' };
  });
  stubEnv({ ...inputs, ...workflow, ACTION: 'rollback', MODEL: model, BUILD_ID: buildId, API_BASE_URL: outcome === 'skipped' ? undefined : base.API_BASE_URL });
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(storage, 'r2Storage').mockReturnValue({ get, put, head: vi.fn(), list: vi.fn(), delete: vi.fn() });
  const run = maintenance.maintenanceWorkflow;
  vi.spyOn(maintenance, 'maintenanceWorkflow').mockImplementation(options => run({ ...options, receiptPath }));
  vi.spyOn(publication, 'rollback').mockImplementation(async (_store, _model, _target, _authority, _now, options) => {
    expect(typeof options?.preflight).toBe(outcome === 'skipped' ? 'undefined' : 'function');
    options!.onPointerOutcome!('confirmed');
    options!.onActivation!({ epoch: 1, activation });
  });
  const probe = vi.mocked(verifyPublishedForecast).mockReset().mockImplementation(async () => {
    if (outcome === 'slow') throw new ServingSlow('timeout');
    if (outcome === 'superseded') pointer.epoch++;
    if (outcome !== 'verified') throw new Error('decode failure');
  });
  try {
    const command = runOperation('maintenance');
    const failed = outcome === 'missing' || outcome === 'failed';
    if (failed) await expect(command).rejects.toThrow(outcome === 'missing' ? 'manifest missing' : 'decode failure');
    else await command;
    expect(JSON.parse(readFileSync(receiptPath, 'utf8'))).toMatchObject({
      status: failed ? 'failed' : 'complete', rollbackOutcome: 'confirmed', servingOutcome: failed ? 'failed' : outcome
    });
    expect(probe).toHaveBeenCalledTimes(['missing', 'skipped'].includes(outcome) ? 0 : 1);
    expect(put).toHaveBeenCalledTimes(outcome === 'verified' ? 1 : 0);
    if (outcome === 'slow' || outcome === 'superseded') expect(log).toHaveBeenCalledWith(expect.stringMatching(`^::warning::.*${outcome}`));
  } finally {
    vi.restoreAllMocks(); vi.unstubAllEnvs();
  }
});

it('probes the rollback candidate before moving the pointer when API_BASE_URL is set', async () => {
  const manifest = fixtureManifestV5(), { model, buildId, cycle, expiresAt } = manifest;
  const entry = { buildId, cycle, expiresAt, manifestKey: `builds/${model}/${buildId}/manifest.json` };
  const dir = await temp.dir(), receiptPath = join(dir, 'maintenance.json');
  const storeMock = { get: vi.fn(), put: vi.fn(), head: vi.fn(), list: vi.fn(), delete: vi.fn() };
  stubEnv({ ...inputs, ...workflow, ACTION: 'rollback', MODEL: model, BUILD_ID: buildId, API_BASE_URL: base.API_BASE_URL });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(storage, 'r2Storage').mockReturnValue(storeMock);
  const run = maintenance.maintenanceWorkflow;
  vi.spyOn(maintenance, 'maintenanceWorkflow').mockImplementation(options => run({ ...options, receiptPath }));
  const probe = vi.mocked(probeCandidate).mockReset().mockRejectedValueOnce(new Error('candidate probe failed'));
  vi.spyOn(publication, 'rollback').mockImplementation(async (_store, _model, _target, _authority, _now, options) => {
    expect(options?.preflight).toBeTypeOf('function');
    await options!.preflight!(manifest, entry, 'a'.repeat(64));
    options!.onPointerOutcome!('confirmed');
  });
  try {
    await expect(runOperation('maintenance')).rejects.toThrow('candidate probe failed');
    expect(probe).toHaveBeenCalledOnce();
    expect(probe).toHaveBeenCalledWith(
      expect.objectContaining({ store: storeMock, apiBaseUrl: base.API_BASE_URL, signal: expect.any(AbortSignal) }),
      { manifest, entry, digest: 'a'.repeat(64) }
    );
    expect(JSON.parse(readFileSync(receiptPath, 'utf8'))).toMatchObject({ status: 'failed', rollbackOutcome: 'not-attempted', servingOutcome: 'skipped' });
  } finally {
    vi.restoreAllMocks(); vi.unstubAllEnvs();
  }
});

it('admits the series workflow and keeps the forecast publisher gate on forecast and maintenance', () => {
  const series = { ...workflow, MODEL: 'gfs', TARGET_ENV: 'staging', GITHUB_WORKFLOW_REF: 'owner/repo/.github/workflows/forecast-series.yml@refs/heads/main' };
  expect(() => seriesWorkflowAuthority(series)).not.toThrow();
  expect(() => workflowAuthority(series)).toThrow('serialized');
  expect(() => seriesWorkflowAuthority(workflow)).toThrow('forecast-series');
});

it.each(['forecast-terrain', 'forecast-plan', 'forecast-shard', 'forecast-xc', 'forecast', 'forecast-series', 'launch-file', 'xc-file'])('requires workflow authority, not current main, before new %s work', async command => {
  stubEnv({ ...inputs, ...workflow, RESUME_RUN_ID: undefined, GITHUB_WORKFLOW_REF: 'owner/repo/.github/workflows/deploy.yml@refs/heads/main' });
  vi.mocked(assertCurrentMain).mockClear();
  try {
    await expect(runOperation(command)).rejects.toThrow('serialized');
    expect(assertCurrentMain).not.toHaveBeenCalled();
  } finally { vi.unstubAllEnvs(); }
});

it.each([
  { command: 'forecast-xc', file: 'forecast', writer: writePlannedXcFile, other: writeXcFile, args: [DEFAULT_MODEL, 'output'] },
  { command: 'xc-file', file: 'forecast-series', writer: writeXcFile, other: writePlannedXcFile, args: [DEFAULT_MODEL, {}] }
])('$command writes XC files for the $file workflow', async ({ command, file, writer, other, args }) => {
  stubEnv({ ...inputs, ...workflow, MODEL: DEFAULT_MODEL, RESUME_RUN_ID: undefined, SERIES_BUILD_ID: '', GITHUB_STEP_SUMMARY: undefined,
    GITHUB_WORKFLOW_REF: `owner/repo/.github/workflows/${file}.yml@refs/heads/main` });
  const store = { get: vi.fn(), put: vi.fn(), head: vi.fn(), list: vi.fn(), delete: vi.fn() }, log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const r2 = vi.spyOn(storage, 'r2Storage').mockReturnValue(store);
  vi.mocked(writer).mockClear(); vi.mocked(other).mockClear();
  try {
    await runOperation(command);
    expect(vi.mocked(writer).mock.calls).toEqual([[store, ...args]]);
    expect(other).not.toHaveBeenCalled();
  } finally { vi.unstubAllEnvs(); log.mockRestore(); r2.mockRestore(); }
});

it('derives publication bucket from the selected Wrangler environment and needs one account ID', () => {
  const env = { ...base, R2_ACCESS_KEY_ID: 'access', R2_SECRET_ACCESS_KEY: 'secret', R2_BUCKET: 'ignored-stale-variable' };
  expect(validatePublicationEnvironment(env, config)).toMatchObject({ accountId: account, r2Bucket: config.staging.bucket });
  expect(validatePublicationEnvironment({ ...env, TARGET_ENV: 'production' }, config).r2Bucket).toBe(config.production.bucket);
  for (const name of ['CLOUDFLARE_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']) expect(() => validatePublicationEnvironment({ ...env, [name]: '' }, config)).toThrow(name);
  expect(() => validatePublicationEnvironment({ ...env, TARGET_ENV: 'preview' }, config)).toThrow('TARGET_ENV');
});

it('requires an encryption key and excludes parent credentials from shards', () => {
  expect(() => validateShardEnvironment(base, config)).toThrow('FORECAST_SHARD_CREDENTIAL_KEY');
  const env = { ...base, CLOUDFLARE_API_TOKEN: undefined, FORECAST_SHARD_CREDENTIAL_KEY: 'ab'.repeat(32) };
  expect(validateShardEnvironment(env, config)).toMatchObject({ r2Bucket: config.staging.bucket, credentialKey: env.FORECAST_SHARD_CREDENTIAL_KEY });
  expect(() => validateShardEnvironment({ ...env, FORECAST_SHARD_CREDENTIAL_KEY: 'short' }, config)).toThrow('FORECAST_SHARD_CREDENTIAL_KEY');
  for (const key of [...parentCredentials, ...namedKeys, 'FORECAST_EXAMPLE_SHARD_CREDENTIAL_KEY']) expect(() => validateShardEnvironment({ ...env, [key]: 'publisher' }, config)).toThrow(key);
});

it('opens frozen shard storage after main advances using the validated plan and encrypted artifact', async () => {
  const plan = shardPlan();
  vi.mocked(readBuildPlan).mockResolvedValue(plan as Awaited<ReturnType<typeof readBuildPlan>>);
  const shardEnv = { CLOUDFLARE_ACCOUNT_ID: account, R2_BUCKET: config.staging.bucket, FORECAST_SHARD_CREDENTIAL_KEY: 'ab'.repeat(32) };
  const envelope = Buffer.from(sealShardCredentials({ ...shardEnv, R2_ACCESS_KEY_ID: 'publisher', R2_SECRET_ACCESS_KEY: 'publisher-secret' }, plan as Parameters<typeof sealShardCredentials>[1]));
  vi.mocked(readLocalFile).mockResolvedValue(envelope);
  stubEnv({ ...base, ...workflow, SHARD_ID: '1', RESUME_RUN_ID: undefined, FORECAST_SHARD_CREDENTIAL_KEY: shardEnv.FORECAST_SHARD_CREDENTIAL_KEY });
  for (const key of [...parentCredentials, ...namedKeys]) vi.stubEnv(key, undefined);
  vi.mocked(assertCurrentMain).mockReset().mockRejectedValue(new Error('superseded'));
  vi.mocked(spawn).mockClear();
  try {
    await runOperation('forecast-shard');
    expect(assertCurrentMain).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expect(readBuildPlan).toHaveBeenCalledWith('output/plan.json');
    expect(runForecastShard).toHaveBeenCalledOnce();
    const [shard, store] = vi.mocked(runForecastShard).mock.calls[0]!;
    expect(shard).toBe(1);
    expect(process.env.FORECAST_SHARD_CREDENTIAL_KEY).toBeUndefined();
    expect(readLocalFile).toHaveBeenCalledWith('output/shard-credentials.json', 16 * 1024);
    expect(r2ShardStorage).toHaveBeenCalledWith(shardEnv, plan, envelope);
    expect(store).toBe(vi.mocked(r2ShardStorage).mock.results[0]!.value);
    await expect(store!.list('')).rejects.toThrow('cannot list');
    vi.stubEnv('FORECAST_SHARD_CREDENTIAL_KEY', shardEnv.FORECAST_SHARD_CREDENTIAL_KEY);
    vi.mocked(readBuildPlan).mockResolvedValueOnce({ ...plan, model: otherModel } as Awaited<ReturnType<typeof readBuildPlan>>);
    await expect(runOperation('forecast-shard')).rejects.toThrow('differs from the workflow model');
    expect(runForecastShard).toHaveBeenCalledOnce();
  } finally { vi.unstubAllEnvs(); vi.mocked(readLocalFile).mockReset(); vi.mocked(runForecastShard).mockReset(); vi.mocked(readBuildPlan).mockReset(); vi.mocked(r2ShardStorage).mockClear(); vi.mocked(assertCurrentMain).mockReset(); }
});

it('seals the plan with the environment key only after the bucket lock and control upload', async () => {
  const plan = { ...shardPlan(), groups: [[1]], cycle: new Date().toISOString() };
  const root = await temp.dir(), output = join(root, 'output'), key = 'ab'.repeat(32);
  stubEnv({ ...base, ...workflow, R2_ACCESS_KEY_ID: 'publisher', R2_SECRET_ACCESS_KEY: 'publisher-secret', FORECAST_SHARD_CREDENTIAL_KEY: key, TERRAIN_CATALOG_REF: '{}',
    GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: undefined });
  vi.mocked(planForecast).mockReset();
  vi.mocked(planForecast).mockResolvedValueOnce(plan as Awaited<ReturnType<typeof planForecast>>)
    .mockResolvedValueOnce(plan as Awaited<ReturnType<typeof planForecast>>).mockResolvedValueOnce(null);
  vi.mocked(writeFile).mockResolvedValue(undefined);
  for (const mock of [sealShardCredentials, spawn, writeFile, assertBuildBucketLock, uploadForecastControlPlan]) vi.mocked(mock).mockClear();
  try {
    vi.stubEnv('FORECAST_SHARD_CREDENTIAL_KEY', 'short');
    await expect(runOperation('forecast-plan')).rejects.toThrow('32 bytes');
    expect(planForecast).not.toHaveBeenCalled();
    vi.stubEnv('FORECAST_SHARD_CREDENTIAL_KEY', key);
    vi.mocked(assertBuildBucketLock).mockRejectedValueOnce(new Error('lock missing'));
    await expect(runOperation('forecast-plan')).rejects.toThrow('lock missing');
    expect(uploadForecastControlPlan).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
    expect(sealShardCredentials).not.toHaveBeenCalled();
    await runOperation('forecast-plan');
    expect(uploadForecastControlPlan).toHaveBeenCalledWith(expect.anything(), 'output', plan);
    expect(vi.mocked(assertBuildBucketLock).mock.invocationCallOrder[1]).toBeLessThan(vi.mocked(uploadForecastControlPlan).mock.invocationCallOrder[0]!);
    expect(vi.mocked(uploadForecastControlPlan).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(sealShardCredentials).mock.invocationCallOrder[0]!);
    const [path, envelope, options] = vi.mocked(writeFile).mock.calls[0]!;
    expect([path, options]).toEqual(['output/shard-credentials.json', { mode: 0o600 }]);
    const shardEnv = { CLOUDFLARE_ACCOUNT_ID: account, R2_BUCKET: config.staging.bucket, FORECAST_SHARD_CREDENTIAL_KEY: key };
    expect(() => r2ShardStorage(shardEnv, plan, Buffer.from(String(envelope)))).not.toThrow();
    expect(() => r2ShardStorage(shardEnv, { ...plan, buildId: plan.buildId.replace('0000-4000', '0001-4000') }, Buffer.from(String(envelope)))).toThrow();
    const visible = [readFileSync(output, 'utf8'), String(envelope)].join('\n');
    for (const secret of [key, 'publisher-secret']) expect(visible).not.toContain(secret);
    await runOperation('forecast-plan');
    expect(spawn).not.toHaveBeenCalled();
    expect(writeFile).toHaveBeenCalledOnce();
    expect(uploadForecastControlPlan).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllEnvs();
    vi.mocked(writeFile).mockReset(); vi.mocked(planForecast).mockReset(); vi.mocked(assertBuildBucketLock).mockReset();
  }
});

it('refuses a repair deploy triggered by a push event', async () => {
  stubEnv({ ...inputs, ...workflow, GITHUB_EVENT_NAME: 'push', REPAIR: 'true', RESUME_RUN_ID: undefined });
  vi.mocked(isCurrentMain).mockReset().mockResolvedValue(true);
  vi.mocked(spawn).mockClear();
  try {
    await expect(runOperation('deploy')).rejects.toThrow('Repair deploys must be started manually');
    expect(spawn).not.toHaveBeenCalled();
  } finally { vi.unstubAllEnvs(); vi.mocked(isCurrentMain).mockReset(); }
});

it('stops deployment before Cloudflare when retained-writer admission fails', async () => {
  stubEnv({ ...inputs, ...workflow, RESUME_RUN_ID: undefined });
  vi.mocked(isCurrentMain).mockReset().mockResolvedValue(true);
  vi.mocked(spawn).mockClear().mockImplementationOnce(() => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
    process.nextTick(() => child.emit('close', 1));
    return child as unknown as ReturnType<typeof spawn>;
  });
  const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
  await expect(runOperation('deploy')).rejects.toThrow('descriptors.test.ts exited 1');
  expect(spawn).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});

it('checks API destinations and account identity before invoking Cloudflare', () => {
  expect(validateCiEnvironment(base, config).apiBaseUrl).toBe(base.API_BASE_URL);
  expect(() => validateCiEnvironment({ ...base, CLOUDFLARE_ACCOUNT_ID: 'short' }, config)).toThrow('ACCOUNT_ID');
  for (const API_BASE_URL of ['http://api.example', 'https://user:pass@api.example', 'https://api.example/path', 'https://api.example?token=x', 'https://wrong-worker.account.workers.dev']) expect(() => validateCiEnvironment({ ...base, API_BASE_URL }, config)).toThrow('API_BASE_URL');
  expect(() => validateCiEnvironment({ ...base, API_BASE_URL: 'https://windy-av-api-staging.account.workers.dev' }, config)).not.toThrow();
});

it('caps each address at 100,000 point and 200,000 numeric requests, and each location at 100 new estimates, per 10 s in every Wrangler environment', () => {
  const wrangler = JSON.parse(readFileSync(new URL('../apps/api/wrangler.json', import.meta.url), 'utf8'));
  for (const environment of [wrangler, wrangler.env.staging, wrangler.env.production]) {
    expect(environment.ratelimits).toEqual([
      { name: 'SAMPLE_RATE_LIMITER', namespace_id: expect.stringMatching(/^\d+$/), simple: { limit: 100000, period: 10 } },
      { name: 'NUMERIC_RATE_LIMITER', namespace_id: expect.stringMatching(/^\d+$/), simple: { limit: 200000, period: 10 } },
      // One count for all callers of a location.
      { name: 'ESTIMATE_RATE_LIMITER', namespace_id: expect.stringMatching(/^\d+$/), simple: { limit: 100, period: 10 } },
      { name: 'CLIENT_ERROR_RATE_LIMITER', namespace_id: expect.stringMatching(/^\d+$/), simple: { limit: 30, period: 60 } }
    ]);
  }
  const ids = [wrangler, wrangler.env.staging, wrangler.env.production].flatMap(environment => environment.ratelimits.map((limiter: { namespace_id: string }) => limiter.namespace_id));
  expect(new Set(ids).size).toBe(12);
});

it('reads the BUCKET binding by name', async () => {
  const path = join(await temp.dir(), 'wrangler.json');
  writeFileSync(path, JSON.stringify({ env: Object.fromEntries(Object.entries(config).map(([name, value]) => [name, { name: value.name, r2_buckets: [{ binding: 'OTHER', bucket_name: 'other' }, { binding: 'BUCKET', bucket_name: value.bucket }] }])) }));
  expect(loadWranglerConfig(path)).toEqual(config);
  writeFileSync(path, '{}'); expect(() => loadWranglerConfig(path)).toThrow('BUCKET');
});

it('uses the authenticated canonical Pages hostname and rejects wrong destinations or branches', async () => {
  const project = { name: pages, production_branch: 'main', subdomain: `${pages}-abc.pages.dev`, canonical_deployment: null };
  const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ success: true, result: project }));
  expect(await verifyPagesProduction(validateCiEnvironment(base, config), fetchImpl)).toEqual({ url: `https://${project.subdomain}`, id: null });
  expect(fetchImpl).toHaveBeenCalledWith(`https://api.cloudflare.com/client/v4/accounts/${account}/pages/projects/${pages}`, expect.objectContaining({ headers: { authorization: 'Bearer token' }, signal: expect.any(AbortSignal) }));
  const refusals: [Response, string][] = [
    ...[{ name: 'other' }, { production_branch: 'preview' }, { subdomain: 'evil.example' }, { subdomain: '../host.pages.dev' }]
      .map(patch => [Response.json({ success: true, result: { ...project, ...patch } }), 'Pages project'] as [Response, string]),
    [Response.json({ success: false, result: project }), 'Pages project'], [new Response('', { status: 403 }), '403']
  ];
  for (const [response, message] of refusals) {
    fetchImpl.mockResolvedValueOnce(response);
    await expect(verifyPagesProduction(validateCiEnvironment(base, config), fetchImpl)).rejects.toThrow(message);
  }
});

describe('paired Worker and Pages release', () => {
  const versionOutput = (id = 'candidate', marker = 'revision') => JSON.stringify({
    id, resources: { bindings: [{ name: 'BUCKET', type: 'r2_bucket' }, { name: 'AV_DEPLOYMENT_ID', type: 'plain_text', text: marker }] }
  });
  const release = (first = false) => {
    let worker: LiveWorker = first ? 'first-deploy' : { version: 'before' };
    let id: string | null = first ? null : 'old', latest: { id: string; status: string; revision: string } | undefined;
    const writes: string[] = [];
    const steps = {
      repair: false,
      live: async () => worker, available: vi.fn(async (_required: boolean) => new Map<string, string | undefined>()),
      pages: async () => ({ url: 'https://site.pages.dev', id, revision: id === 'new' ? 'revision' : undefined, latest }),
      revision: vi.fn(async () => 'prior'),
      workerVersion: vi.fn(async (_version: string) => versionOutput()),
      deploy: async () => { writes.push('worker'); worker = { version: 'candidate' }; return worker.version; },
      verify: vi.fn(async () => {}),
      compatible: vi.fn(async (_revision: string, _local: boolean) => {}),
      promote: vi.fn(async () => { writes.push('pages'); id = 'new'; }),
      verifyPages: vi.fn(async (_revision: string) => {}),
      restore: vi.fn(async (target: string) => { writes.push('restore:' + target); id = target; }),
      rollback: vi.fn(async (target: string) => { writes.push('rollback:' + target); worker = { version: target }; }),
      superseded: vi.fn(async () => false), report: vi.fn(), retry: { retries: 0 }, againAfterMs: 0
    };
    return {
      steps, writes, deploy: () => deployPair('production', 'revision', steps),
      failure: () => { latest = { id: 'failed', status: 'failure', revision: 'revision' }; }, replace: (next: string | null = 'newer') => { id = next; },
      replaceWorker: (next: LiveWorker = { version: 'newer' }) => { worker = next; }
    };
  };
  it('runs each shell with the other API before promotion and records both deployments', async () => {
    const { steps, deploy, writes } = release();
    await expect(deploy()).resolves.toBe(true);
    expect(steps.compatible.mock.calls).toEqual([['revision', true], ['prior', false], ['prior', false]]);
    expect(writes).toEqual(['worker', 'pages']);
    expect(steps.report.mock.calls).toEqual([
      ['before', 'old', { version: 'before' }, 'prior'], ['after', 'new', { version: 'candidate' }, 'revision']
    ]);
  });
  describe('a Worker that already serves this code', () => {
    const kept = (code = 'same', repair = false, latest = 'before') => {
      const pair = release();
      Object.assign(pair.steps, { repair, code: vi.fn(async (_airspace?: string) => 'same'), latestVersion: vi.fn(async () => latest) });
      pair.steps.workerVersion.mockResolvedValue(JSON.stringify({ id: 'before', resources: { bindings: [{ name: 'AV_API_CODE', type: 'plain_text', text: code }] } }));
      return pair;
    };
    it('keeps it, with its cache, and promotes Pages alone', async () => {
      const { steps, deploy, writes } = kept();
      await expect(deploy()).resolves.toBe(true);
      expect(writes).toEqual(['pages']);
      expect(steps.verify).not.toHaveBeenCalled();
      expect(steps.superseded).toHaveBeenCalled();
      expect(steps.report.mock.calls.at(-1)).toEqual(['after', 'new', { version: 'before' }, 'revision']);
    });
    it('restores only Pages when the release fails', async () => {
      const { steps, deploy, writes } = kept();
      steps.verifyPages.mockRejectedValueOnce(new Error('missing asset'));
      await expect(deploy()).rejects.toThrow('missing asset');
      expect(writes).toEqual(['pages', 'restore:old']);
      expect(steps.rollback).not.toHaveBeenCalled();
    });
    it('deploys when the live code cannot be read', async () => {
      const { steps, deploy, writes } = kept();
      steps.workerVersion.mockRejectedValueOnce(new Error('versions view failed'));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try { await expect(deploy()).resolves.toBe(true); } finally { warn.mockRestore(); }
      expect(writes).toEqual(['worker', 'pages']);
    });
    it('still cuts the airspace over from the kept Worker, and rolls back to it', async () => {
      const pair = kept();
      Object.assign(pair.steps, { airspaceUrl: 'https://site/airspace/new', airspaceReady: vi.fn<(url: string) => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValue(true) });
      pair.steps.workerVersion.mockResolvedValue(JSON.stringify({ id: 'before', resources: { bindings: [
        { name: 'AV_API_CODE', type: 'plain_text', text: 'same' }, { name: 'AV_AIRSPACE_URL', type: 'plain_text', text: 'https://site/airspace/old' }] } }));
      pair.steps.verify.mockRejectedValue(new Error('lost model'));
      await expect(pair.deploy()).rejects.toThrow();
      expect((pair.steps as unknown as { code: ReturnType<typeof vi.fn> }).code).toHaveBeenCalledWith('https://site/airspace/old');
      expect(pair.writes.filter(write => write.startsWith('worker') || write.startsWith('rollback'))).toEqual(['worker', 'rollback:before']);
    });
    it.each([['other code', 'other', false, 'before'], ['a repair', 'same', true, 'before'], ['a newer upload', 'same', false, 'newer']])('deploys for %s', async (_, code, repair, latest) => {
      const { deploy, writes } = kept(code, repair, latest);
      await expect(deploy()).resolves.toBe(true);
      expect(writes).toEqual(['worker', 'pages']);
    });
  });
  function ambiguousRelease(after?: LiveWorker) {
    const pair = release();
    const deploy = pair.steps.deploy;
    pair.steps.deploy = async () => {
      await deploy();
      if (after) pair.replaceWorker(after);
      throw new Error('Missing Worker version in Wrangler output');
    };
    return pair;
  }
  it('verifies a promoted Worker with a lost CLI version before promoting Pages', async () => {
    const { steps, deploy, writes } = ambiguousRelease();
    await expect(deploy()).resolves.toBe(true);
    expect(steps.workerVersion).toHaveBeenCalledWith('candidate');
    expect(steps.verify).toHaveBeenCalledOnce();
    expect(writes).toEqual(['worker', 'pages']);
  });
  it('restores the previous Worker if the reconciled promotion fails both checks', async () => {
    const { steps, deploy, writes } = ambiguousRelease();
    steps.verify.mockRejectedValue(new Error('lost model'));
    await expect(deploy()).rejects.toThrow('lost model');
    expect(steps.verify).toHaveBeenCalledTimes(2);
    expect(writes).toEqual(['worker', 'rollback:before']);
  });
  it('leaves a successor alone when the edge could still serve our marker', async () => {
    const { steps, deploy, writes } = ambiguousRelease({ version: 'successor' });
    steps.workerVersion.mockResolvedValue(versionOutput('successor', 'next-revision'));
    await expect(deploy()).rejects.toThrow('Cannot confirm Worker deployment marker');
    expect(steps.workerVersion).toHaveBeenCalledWith('successor');
    expect(steps.verify).not.toHaveBeenCalled();
    expect(writes).toEqual(['worker']);
  });
  it.each(['unchanged', 'unknown', 'wrong version', 'wrong marker', 'unmarked', 'unreadable', 'takeover'])('leaves an ambiguous Worker alone on %s', async cause => {
    const after = cause === 'unchanged' ? { version: 'before' } : cause === 'unknown' ? 'unknown' : undefined;
    const { steps, deploy, writes, replaceWorker } = ambiguousRelease(after);
    if (cause === 'wrong version') steps.workerVersion.mockResolvedValue(versionOutput('different'));
    if (cause === 'wrong marker') steps.workerVersion.mockResolvedValue(versionOutput('candidate', 'other'));
    if (cause === 'unmarked') steps.workerVersion.mockResolvedValue('{"id":"candidate","resources":{"bindings":[]}}');
    if (cause === 'unreadable') steps.workerVersion.mockResolvedValue('invalid');
    if (cause === 'takeover') steps.workerVersion.mockImplementation(async () => { replaceWorker(); return versionOutput(); });
    await expect(deploy()).rejects.toThrow();
    expect(writes).toEqual(['worker']);
    expect(steps.verify).not.toHaveBeenCalled();
  });
  it('stops an incompatible new shell before either write', async () => {
    const { steps, deploy, writes } = release();
    steps.compatible.mockRejectedValueOnce(new Error('catalog'));
    await expect(deploy()).rejects.toThrow('catalog');
    expect(writes).toEqual([]);
  });
  it('reverts just the Worker if the old shell was healthy before and cannot open a held run after', async () => {
    const { steps, deploy, writes } = release();
    steps.compatible.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('held run'));
    await expect(deploy()).rejects.toThrow('held run');
    expect(writes).toEqual(['worker', 'rollback:before']);
    expect(steps.compatible.mock.calls).toEqual([['revision', true], ['prior', false], ['prior', false], ['prior', false]]);
  });
  it('releases and promotes when the live app already fails before the deploy, and skips old-shell checks on rollback too', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { steps, deploy, writes } = release();
      steps.compatible.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('blank live app'));
      await expect(deploy()).resolves.toBe(true);
      expect(writes).toEqual(['worker', 'pages']);
      expect(steps.compatible.mock.calls).toEqual([['revision', true], ['prior', false]]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('live app failed its pre-deploy check'));

      const failedPages = release();
      failedPages.steps.compatible.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('blank live app'));
      failedPages.steps.verifyPages.mockRejectedValueOnce(new Error('bad asset'));
      await expect(failedPages.deploy()).rejects.toThrow('bad asset');
      expect(failedPages.writes).toEqual(['worker', 'pages', 'restore:old', 'rollback:before']);
      expect(failedPages.steps.compatible.mock.calls).toEqual([['revision', true], ['prior', false]]);
    } finally { warn.mockRestore(); }
  });
  it('releases in repair mode while the catalog does not answer, and still blocks without repair before the first write', async () => {
    const blocked = release();
    blocked.steps.available.mockRejectedValue(new Error('the catalog before the deploy did not answer'));
    await expect(blocked.deploy()).rejects.toThrow('catalog before the deploy');
    expect(blocked.writes).toEqual([]);

    const repaired = release();
    repaired.steps.repair = true;
    repaired.steps.available.mockRejectedValue(new Error('the catalog before the deploy did not answer'));
    repaired.steps.compatible.mockRejectedValue(new Error('live API down'));
    await expect(repaired.deploy()).resolves.toBe(true);
    expect(repaired.writes).toEqual(['worker', 'pages']);
    expect(repaired.steps.available).not.toHaveBeenCalled();
    expect(repaired.steps.compatible).not.toHaveBeenCalled();
    expect(repaired.steps.verify).toHaveBeenCalledOnce();
    expect(repaired.steps.verifyPages).toHaveBeenCalledWith('revision');
  });
  it('releases in repair mode when the live page has no build marker', async () => {
    const { steps, deploy, writes } = release();
    steps.repair = true;
    steps.revision.mockRejectedValue(new Error('Missing prior Pages revision'));
    await expect(deploy()).resolves.toBe(true);
    expect(writes).toEqual(['worker', 'pages']);
    expect(steps.revision).not.toHaveBeenCalled();
    expect(steps.verify).toHaveBeenCalledOnce();
    expect(steps.verifyPages).toHaveBeenCalledWith('revision');
  });
  it('restores Pages and rolls back the Worker in repair mode when verifyPages fails after promotion', async () => {
    const { steps, deploy, writes } = release();
    steps.repair = true;
    steps.verifyPages.mockRejectedValueOnce(new Error('missing asset'));
    await expect(deploy()).rejects.toThrow('missing asset');
    expect(writes).toEqual(['worker', 'pages', 'restore:old', 'rollback:before']);
    expect(steps.verifyPages.mock.calls).toEqual([['revision']]);
  });
  it.each(['wrong revision', 'missing asset'])('restores Pages first on %s, checks both and still fails', async reason => {
    const { steps, deploy, writes } = release();
    steps.verifyPages.mockRejectedValueOnce(new Error(reason));
    await expect(deploy()).rejects.toThrow(reason);
    expect(writes).toEqual(['worker', 'pages', 'restore:old', 'rollback:before']);
    expect(steps.verifyPages.mock.calls).toEqual([['revision'], ['prior']]);
  });
  it.each(['promoted', 'failed', 'unknown'])('reconciles a Pages timeout when %s', async status => {
    const { steps, deploy, writes, failure } = release();
    const promote = steps.promote.getMockImplementation()!;
    steps.promote.mockImplementation(async () => {
      if (status === 'promoted') await promote();
      if (status === 'failed') failure();
      throw new Error('timeout');
    });
    await expect(deploy()).rejects.toThrow('timeout');
    expect(writes).toEqual(status === 'promoted' ? ['worker', 'pages', 'restore:old', 'rollback:before']
      : status === 'failed' ? ['worker', 'rollback:before'] : ['worker']);
  });
  it('does not treat an earlier failure of the same revision as a terminal promotion', async () => {
    const { steps, deploy, writes, failure } = release();
    failure();
    steps.promote.mockRejectedValueOnce(new Error('timeout'));
    await expect(deploy()).rejects.toThrow('unresolved');
    expect(writes).toEqual(['worker']);
  });
  it.each(['restore', 'newer Pages', 'newer Worker'])('keeps a compatible Worker on failed %s', async cause => {
    const { steps, deploy, writes, replace, replaceWorker } = release();
    steps.verifyPages.mockImplementationOnce(async () => {
      if (cause === 'newer Pages') replace();
      if (cause === 'newer Worker') replaceWorker();
      throw new Error('timeout');
    });
    if (cause === 'restore') steps.restore.mockRejectedValueOnce(new Error('failed'));
    await expect(deploy()).rejects.toThrow('unresolved');
    expect(writes).toEqual(cause === 'newer Worker' ? ['worker', 'pages', 'restore:old'] : ['worker', 'pages']);
    if (cause === 'newer Worker') expect(await steps.live()).toEqual({ version: 'newer' });
  });
  it('has no recovery target on first promotion', async () => {
    const { steps, deploy, writes } = release(true);
    steps.verifyPages.mockRejectedValueOnce(new Error('asset'));
    await expect(deploy()).rejects.toThrow('no recovery target');
    expect(writes).toEqual(['worker', 'pages']);
  });
  it('stops a superseded release without undoing the next deploy once live ownership moves', async () => {
    const { steps, deploy, writes, replace } = release();
    steps.verifyPages.mockImplementationOnce(async () => {
      steps.superseded.mockResolvedValue(true);
      replace();
      throw new Error('timeout');
    });
    await expect(deploy()).resolves.toBe(false);
    expect(writes).toEqual(['worker', 'pages']);
  });
  it('rolls back Pages and Worker and fails visibly when main advances without changing live ownership', async () => {
    const { steps, deploy, writes } = release();
    steps.verifyPages.mockImplementationOnce(async () => {
      steps.superseded.mockResolvedValue(true);
      throw new Error('timeout');
    });
    await expect(deploy()).rejects.toThrow('timeout');
    expect(writes).toEqual(['worker', 'pages', 'restore:old', 'rollback:before']);
  });
  it('rolls back the Worker and fails visibly when verification fails after a new main commit leaves live ownership unchanged', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { steps, deploy, writes } = release();
      steps.verify.mockImplementation(async () => {
        steps.superseded.mockResolvedValue(true);
        throw new Error('lost gfs');
      });
      await expect(deploy()).rejects.toThrow('lost gfs');
      expect(writes).toEqual(['worker', 'rollback:before']);
      expect(await steps.live()).toEqual({ version: 'before' });
    } finally { vi.restoreAllMocks(); }
  });
  it.each([true, false])('skips Worker rollback when a newer live owner is already active (superseded=%s)', async isSuperseded => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { steps, deploy, writes, replaceWorker } = release();
      steps.verify.mockImplementation(async () => {
        if (isSuperseded) steps.superseded.mockResolvedValue(true);
        replaceWorker();
        throw new Error('lost gfs');
      });
      if (isSuperseded) await expect(deploy()).resolves.toBe(false);
      else await expect(deploy()).rejects.toThrow('Deployment ownership changed');
      expect(writes).toEqual(['worker']);
      expect(await steps.live()).toEqual({ version: 'newer' });
    } finally { vi.restoreAllMocks(); }
  });
  it.each(['rollback-error', 'unknown-live'])('fails visibly when Worker recovery cannot restore a healthy version after main advances (%s)', async cause => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { steps, deploy, writes, replaceWorker } = release();
      steps.verify.mockImplementation(async () => {
        steps.superseded.mockResolvedValue(true);
        if (cause === 'unknown-live') replaceWorker('unknown');
        throw new Error('lost gfs');
      });
      if (cause === 'rollback-error') steps.rollback.mockRejectedValueOnce(new Error('healthz not ready'));
      const thrown = await deploy().catch((caught: unknown) => caught);
      expect(thrown).toBeInstanceOf(AggregateError);
      expect((thrown as AggregateError).errors.map(item => (item as Error).message)).toEqual([
        'lost gfs',
        cause === 'rollback-error' ? 'healthz not ready' : 'Deployment ownership changed'
      ]);
      expect(writes).toEqual(['worker']);
    } finally { vi.restoreAllMocks(); }
  });
  it('does not treat an external revert to the prior Worker or prior Pages as a newer owner when superseded', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const workerRevert = release();
      workerRevert.steps.verify.mockImplementation(async () => {
        workerRevert.steps.superseded.mockResolvedValue(true);
        workerRevert.replaceWorker({ version: 'before' });
        throw new Error('lost gfs');
      });
      await expect(workerRevert.deploy()).rejects.toThrow('Deployment ownership changed');
      expect(workerRevert.writes).toEqual(['worker']);

      const pagesRevert = release();
      pagesRevert.steps.verifyPages.mockImplementationOnce(async () => {
        pagesRevert.steps.superseded.mockResolvedValue(true);
        pagesRevert.replace('old');
        throw new Error('timeout');
      });
      await expect(pagesRevert.deploy()).rejects.toThrow('unresolved');
      expect(pagesRevert.writes).toEqual(['worker', 'pages']);
    } finally { vi.restoreAllMocks(); }
  });
  it('completes Pages promotion rather than exiting half-deployed when main advances after the Worker write', async () => {
    const { steps, deploy, writes } = release();
    steps.verify.mockImplementationOnce(async () => {
      steps.superseded.mockResolvedValue(true);
    });
    await expect(deploy()).resolves.toBe(true);
    expect(writes).toEqual(['worker', 'pages']);
  });
  it('rolls back the still-broken surface under split ownership without clobbering the newer surface', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const brokenWorker = release();
      brokenWorker.steps.verify.mockImplementation(async () => {
        brokenWorker.steps.superseded.mockResolvedValue(true);
        brokenWorker.replace('newer');
        throw new Error('lost gfs');
      });
      await expect(brokenWorker.deploy()).rejects.toThrow('lost gfs');
      expect(brokenWorker.writes).toEqual(['worker', 'rollback:before']);
      expect(await brokenWorker.steps.live()).toEqual({ version: 'before' });

      const brokenPages = release();
      brokenPages.steps.verifyPages.mockImplementationOnce(async () => {
        brokenPages.steps.superseded.mockResolvedValue(true);
        brokenPages.replaceWorker({ version: 'newer' });
        throw new Error('bad asset');
      });
      await expect(brokenPages.deploy()).resolves.toBe(false);
      expect(brokenPages.writes).toEqual(['worker', 'pages', 'restore:old']);
      expect(await brokenPages.steps.live()).toEqual({ version: 'newer' });
      expect((await brokenPages.steps.pages()).id).toBe('old');
    } finally { vi.restoreAllMocks(); }
  });
  it('preserves the original deployment error if superseded() throws during a replaced-owner check', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { steps, deploy, writes, replaceWorker } = release();
      steps.verify.mockImplementation(async () => {
        steps.superseded.mockRejectedValue(new Error('gh api timeout'));
        replaceWorker();
        throw new Error('lost gfs');
      });
      const thrown = await deploy().catch((caught: unknown) => caught);
      expect(thrown).toBeInstanceOf(AggregateError);
      expect((thrown as AggregateError).errors.map(item => (item as Error).message)).toEqual(['lost gfs', 'Deployment ownership changed']);
      expect(writes).toEqual(['worker']);
    } finally { vi.restoreAllMocks(); }
  });
  it('skips verifying prior Pages when recover(false) sees a newer live Worker', async () => {
    const { steps, deploy, writes, replaceWorker } = release();
    steps.compatible.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockImplementationOnce(async () => {
      steps.superseded.mockResolvedValue(true);
      replaceWorker();
      throw new Error('held run');
    });
    await expect(deploy()).resolves.toBe(false);
    expect(writes).toEqual(['worker']);
    expect(steps.verifyPages).not.toHaveBeenCalled();
  });

  describe('airspace deploy order', () => {
    const oldAirspace = 'https://www.windmark.app/airspace/airspace-2026-12-14-1';
    const newAirspace = 'https://www.windmark.app/airspace/airspace-2026-12-28-2';

    const airspaceRelease = (opts?: { newAlreadyLive?: boolean; pagesServesNew?: boolean; priorAirspace?: string | null }) => {
      let worker: LiveWorker = { version: 'before' };
      let id: string | null = 'old';
      let seq = 0;
      const liveAirspace = new Set<string>([oldAirspace, ...(opts?.newAlreadyLive ? [newAirspace] : [])]);
      const writes: string[] = [];
      const initialPriorAirspace = opts?.priorAirspace === undefined ? oldAirspace : opts.priorAirspace ?? undefined;
      const versionBindings = new Map<string, string | undefined>([['before', initialPriorAirspace]]);
      const steps = {
        airspaceUrl: newAirspace,
        airspaceReady: vi.fn(async (url: string) => liveAirspace.has(url)),
        live: async () => worker,
        available: async () => new Map(),
        pages: async () => ({ url: 'https://site.pages.dev', id, revision: id === 'new' ? 'revision' : undefined, latest: undefined }),
        revision: async () => 'prior',
        workerVersion: vi.fn(async (version: string) => JSON.stringify({
          id: version,
          resources: {
            bindings: [
              { name: 'AV_DEPLOYMENT_ID', type: 'plain_text', text: version === 'before' ? 'prior' : 'revision' },
              ...(versionBindings.get(version) ? [{ name: 'AV_AIRSPACE_URL', type: 'plain_text', text: versionBindings.get(version) }] : [])
            ]
          }
        })),
        deploy: vi.fn(async (airspaceUrl?: string) => {
          const next = `candidate-${++seq}`;
          writes.push(`worker:${airspaceUrl ?? 'none'}`);
          versionBindings.set(next, airspaceUrl);
          worker = { version: next };
          return next;
        }),
        verify: vi.fn(async () => {}),
        compatible: vi.fn(async (_revision: string, _local: boolean) => {}),
        promote: vi.fn(async () => {
          writes.push('pages');
          id = 'new';
          if (opts?.pagesServesNew !== false) liveAirspace.add(newAirspace);
        }),
        verifyPages: vi.fn(async (_revision: string) => {}),
        restore: vi.fn(async (target: string) => {
          writes.push('restore:' + target);
          id = target;
          if (target === 'old') liveAirspace.delete(newAirspace);
        }),
        rollback: vi.fn(async (target: string) => {
          writes.push('rollback:' + target);
          worker = { version: target };
        }),
        superseded: vi.fn(async () => false),
        report: vi.fn(),
        retry: { retries: 0 },
        againAfterMs: 0
      };
      return {
        steps, writes, deploy: () => deployPair('production', 'revision', steps),
        replaceWorker: (next: LiveWorker = { version: 'newer' }) => { worker = next; }
      };
    };

    it('promotes Pages carrying new airspace before pointing the Worker at the new AV_AIRSPACE_URL', async () => {
      const { steps, writes, deploy } = airspaceRelease();
      await expect(deploy()).resolves.toBe(true);
      expect(writes).toEqual([`worker:${oldAirspace}`, 'pages', `worker:${newAirspace}`]);
      expect(steps.compatible.mock.calls).toEqual([['revision', true], ['prior', false], ['prior', false]]);
      expect(await steps.live()).toEqual({ version: 'candidate-2' });
    });

    it('uses a single Worker deploy when the target AV_AIRSPACE_URL is already live on Pages', async () => {
      const { writes, deploy } = airspaceRelease({ newAlreadyLive: true });
      await expect(deploy()).resolves.toBe(true);
      expect(writes).toEqual([`worker:${newAirspace}`, 'pages']);
    });

    it('rolls back Pages and Worker without sending new AV_AIRSPACE_URL when Pages promotion lacks airspace assets', async () => {
      const { writes, deploy } = airspaceRelease({ pagesServesNew: false });
      await expect(deploy()).rejects.toThrow('Airspace assets');
      expect(writes).toEqual([`worker:${oldAirspace}`, 'pages', 'restore:old', 'rollback:before']);
    });

    it('rolls back cutover Worker, Pages, and prior candidate in order when cutover verification fails', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const { steps, writes, deploy } = airspaceRelease();
        // First Worker deploy passes verify; post-Pages cutover fails both verify attempts.
        steps.verify.mockResolvedValueOnce(undefined).mockRejectedValue(new Error('cutover failed'));
        await expect(deploy()).rejects.toThrow('cutover failed');
        expect(writes).toEqual([
          `worker:${oldAirspace}`,
          'pages',
          `worker:${newAirspace}`,
          'rollback:candidate-1',
          'restore:old',
          'rollback:before'
        ]);
        expect(await steps.live()).toEqual({ version: 'before' });
        expect((await steps.pages()).id).toBe('old');
      } finally { vi.restoreAllMocks(); }
    });

    it('keeps matching Pages live when cutover Worker rollback fails so Worker never points at missing airspace', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const { steps, writes, deploy } = airspaceRelease();
        steps.verify.mockResolvedValueOnce(undefined).mockRejectedValue(new Error('cutover failed'));
        steps.rollback.mockRejectedValueOnce(new Error('rollback refused'));
        const thrown = await deploy().catch((error: unknown) => error);
        expect(thrown).toBeInstanceOf(AggregateError);
        expect(steps.rollback).toHaveBeenCalledWith('candidate-1');
        expect(writes).toEqual([`worker:${oldAirspace}`, 'pages', `worker:${newAirspace}`]);
        expect((await steps.pages()).id).toBe('new');
      } finally { vi.restoreAllMocks(); }
    });

    it('keeps matching Pages live when an ambiguous cutover deploy moves live traffic and fails reconciliation', async () => {
      const { steps, writes, deploy } = airspaceRelease();
      const baseDeploy = steps.deploy.getMockImplementation()!;
      steps.deploy
        .mockImplementationOnce(baseDeploy)
        .mockImplementationOnce(async airspaceUrl => {
          await baseDeploy(airspaceUrl);
          throw new Error('Missing Worker version in Wrangler output');
        });
      const baseVersion = steps.workerVersion.getMockImplementation()!;
      steps.workerVersion.mockImplementation(async version =>
        version === 'candidate-2' ? 'unreadable-json' : baseVersion(version));
      await expect(deploy()).rejects.toThrow('Cannot confirm Worker deployment marker');
      expect(writes).toEqual([`worker:${oldAirspace}`, 'pages', `worker:${newAirspace}`]);
      expect(await steps.live()).toEqual({ version: 'candidate-2' });
      expect((await steps.pages()).id).toBe('new');
      expect(steps.restore).not.toHaveBeenCalled();
      expect(steps.rollback).not.toHaveBeenCalled();
    });

    it.each([true, false])('does not revert Pages when a newer Worker takes over during cutover verification (superseded=%s)', async isSuperseded => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const { steps, writes, deploy, replaceWorker } = airspaceRelease();
        steps.verify
          .mockResolvedValueOnce(undefined)
          .mockImplementation(async () => {
            if (isSuperseded) steps.superseded.mockResolvedValue(true);
            replaceWorker({ version: 'newer' });
            throw new Error('cutover check failed');
          });
        if (isSuperseded) await expect(deploy()).resolves.toBe(false);
        else await expect(deploy()).rejects.toThrow('Deployment ownership changed');
        expect(writes).toEqual([`worker:${oldAirspace}`, 'pages', `worker:${newAirspace}`]);
        expect(await steps.live()).toEqual({ version: 'newer' });
        expect((await steps.pages()).id).toBe('new');
        expect(steps.restore).not.toHaveBeenCalled();
        expect(steps.rollback).not.toHaveBeenCalled();
      } finally { vi.restoreAllMocks(); }
    });

    it.each(['invalid json', JSON.stringify({ id: 'different', resources: { bindings: [] } })])(
      'aborts before deploy when prior Worker bindings are malformed or mismatched',
      async output => {
        const { steps, writes, deploy } = airspaceRelease();
        steps.workerVersion.mockResolvedValueOnce(output);
        await expect(deploy()).rejects.toThrow('Cannot read prior Worker bindings');
        expect(writes).toEqual([]);
      }
    );

    it('deploys without AV_AIRSPACE_URL and cuts over after Pages when a valid prior Worker has no airspace binding', async () => {
      const { steps, writes, deploy } = airspaceRelease({ priorAirspace: null });
      await expect(deploy()).resolves.toBe(true);
      expect(writes).toEqual(['worker:none', 'pages', `worker:${newAirspace}`]);
      expect(await steps.live()).toEqual({ version: 'candidate-2' });
    });

    it('validates live airspace tiles.json payloads with isAirspaceLive', async () => {
      const fetchImpl = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(new Response('[1,2,3]', { headers: { 'content-type': 'application/json' } }))
        .mockResolvedValueOnce(new Response('not found', { status: 404 }))
        .mockResolvedValueOnce(new Response('<html>fallback</html>', { headers: { 'content-type': 'text/html' } }))
        .mockResolvedValueOnce(new Response('[]', { headers: { 'content-type': 'application/json' } }))
        .mockResolvedValueOnce(new Response('[16384]', { headers: { 'content-type': 'application/json' } }))
        .mockResolvedValueOnce(new Response('not json', { headers: { 'content-type': 'application/json' } }));
      expect(await isAirspaceLive(`${newAirspace}/`, fetchImpl)).toBe(true);
      expect(fetchImpl).toHaveBeenCalledWith(`${newAirspace}/tiles.json`, expect.objectContaining({ cache: 'no-store' }));
      expect(await isAirspaceLive(newAirspace, fetchImpl)).toBe(false);
      expect(await isAirspaceLive(newAirspace, fetchImpl)).toBe(false);
      expect(await isAirspaceLive(newAirspace, fetchImpl)).toBe(false);
      expect(await isAirspaceLive(newAirspace, fetchImpl)).toBe(false);
      expect(await isAirspaceLive(newAirspace, fetchImpl)).toBe(false);
    });
  });
});

describe('Pages deployment revision verification', () => {
  const deploymentId = `${'a'.repeat(40)}-12345-2`, marker = deploymentMarker(deploymentId);
  const verify = (fetchImpl: typeof fetch, options: { retries?: number; delayMs?: number; timeoutMs?: number } = { retries: 0 }) =>
    verifyPagesRevision({ url: 'https://preview.example/', expectedDeploymentId: deploymentId, apiBaseUrl: 'https://api.example', fetchImpl, ...options });
  const policy = "default-src 'self'; connect-src 'self' https://api.example https://tiles.openfreemap.org; frame-ancestors 'none'";
  const html = (meta: string, csp = policy, referrerPolicy: string | null = 'strict-origin-when-cross-origin') => new Response(
    `<meta ${meta} /><script type="module" src="/assets/index-abc123.js"></script>`,
    { headers: { 'content-security-policy': csp, ...(referrerPolicy !== null ? { 'referrer-policy': referrerPolicy } : {}) } }
  );
  const immutable = () => new Response('export {};', { headers: { 'cache-control': 'public, max-age=31536000, immutable' } });
  const page = (meta: string, cacheControl = 'public, max-age=31536000, immutable') => vi.fn<typeof fetch>(async input => String(input).endsWith('.js')
    ? new Response('export {};', { headers: { 'cache-control': cacheControl } }) : html(meta));
  it('accepts HTML with the exact marker for the deployed commit and immutable hashed assets', async () => {
    const fetchImpl = page(marker);
    await expect(verify(fetchImpl, {})).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledWith(new URL('https://preview.example/assets/index-abc123.js'), expect.anything());
  });

  it('verifies https://www.windmark.app alongside pages.dev on production deploys only, probing /, /launches, /v1/ and /v2/', () => {
    expect(pagesVerificationUrls('production', 'https://windy-av-preview.pages.dev')).toEqual([
      'https://windy-av-preview.pages.dev', 'https://www.windmark.app'
    ]);
    expect(pagesVerificationUrls('staging', 'https://windy-av-preview-staging.pages.dev')).toEqual([
      'https://windy-av-preview-staging.pages.dev'
    ]);
    expect(PAGES_VERIFICATION_PATHS).toEqual(['/', '/launches', '/v1/', '/v2/']);
  });

  it('follows chunks named by entry and transitive modules and fails the release when a named chunk is missing', async () => {
    const imm = { 'cache-control': 'public, max-age=31536000, immutable' };
    const files: Record<string, Response | (() => Response)> = {
      '/assets/index-abc123.js': () => new Response('import"./w-boot11.js";import{a}from"./w-static00.js";const fallback="./worker.js";const d=["assets/w-lazy22.js","assets/s-lazy33.css"];', { headers: imm }),
      '/assets/w-boot11.js': () => new Response('const w="/assets/maplibre-gl-worker-44.js";', { headers: imm }),
      '/assets/w-static00.js': () => new Response('export const a=()=>import("./w-dyn55.js");', { headers: imm }),
      '/assets/w-dyn55.js': () => new Response('export const y=2;', { headers: imm }),
      '/assets/w-lazy22.js': () => new Response('export const x=1;', { headers: imm }),
      '/assets/s-lazy33.css': () => new Response('', { headers: imm }),
      '/assets/maplibre-gl-worker-44.js': () => new Response('self.onmessage=null;', { headers: imm })
    };
    const serve = (missing?: string) => vi.fn<typeof fetch>(async input => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/') return html(marker);
      if (pathname === missing) return new Response('not found', { status: 404 });
      const entry = files[pathname];
      return entry ? (typeof entry === 'function' ? entry() : entry) : new Response('not found', { status: 404 });
    });

    const okFetch = serve();
    await expect(verify(okFetch)).resolves.toBeUndefined();
    const fetchedPaths = new Set(okFetch.mock.calls.map(([input]) => new URL(String(input)).pathname));
    // Non-import string literal `"./worker.js"` is ignored; real static/dynamic imports, preloads, and /assets/ workers are all fetched.
    expect(fetchedPaths).toEqual(new Set(['/', ...Object.keys(files)]));
    expect(fetchedPaths.has('/assets/worker.js')).toBe(false);

    // Missing chunk named only by an entry module fails verifyPagesRevision and rolls back the release.
    await expect(verify(serve('/assets/w-lazy22.js'))).rejects.toThrow(/asset \/assets\/w-lazy22\.js status 404/);
    // Missing transitive chunk named by a sub-module also fails.
    await expect(verify(serve('/assets/maplibre-gl-worker-44.js'))).rejects.toThrow(/asset \/assets\/maplibre-gl-worker-44\.js status 404/);
    // SPA HTML fallback (200 text/html) for a missing chunk also fails.
    const fallbackFetch = vi.fn<typeof fetch>(async input => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/assets/w-lazy22.js') {
        return new Response('<html>fallback</html>', { status: 200, headers: { 'content-type': 'text/html', ...imm } });
      }
      return serve()(input);
    });
    await expect(verify(fallbackFetch)).rejects.toThrow(/asset \/assets\/w-lazy22\.js status 200/);
  });

  it('stages preview upload before promoting, runs watchPages through promote, and skips Pages restore when stagePages fails', async () => {
    const writes: string[] = [];
    let worker: LiveWorker = { version: 'before' };
    let id: string | null = 'old';
    let watchAborted = false;
    const makeSteps = (stageFails = false, verifyFails = false) => ({
      live: async () => worker,
      available: async () => new Map(),
      pages: async () => ({ url: 'https://site.pages.dev', id, revision: id === 'new' ? 'revision' : undefined, latest: undefined }),
      revision: async () => 'prior',
      workerVersion: async (version: string) => JSON.stringify({ id: version, resources: { bindings: [{ name: 'AV_DEPLOYMENT_ID', type: 'plain_text', text: 'revision' }] } }),
      deploy: async () => { writes.push('worker'); worker = { version: 'candidate' }; return 'candidate'; },
      verify: async () => {},
      compatible: async () => {},
      stagePages: async () => {
        writes.push('stagePages');
        if (stageFails) throw new Error('preview upload failed');
      },
      watchPages: async (signal: AbortSignal) => {
        writes.push('watch:start');
        await new Promise<void>(resolve => {
          signal.addEventListener('abort', () => { watchAborted = true; writes.push('watch:stop'); resolve(); }, { once: true });
        });
      },
      promote: async () => { writes.push('promote'); id = 'new'; },
      verifyPages: async (rev: string) => {
        writes.push(`verifyPages:${rev}`);
        if (verifyFails && rev === 'revision') throw new Error('asset /assets/w-missing.js status 404');
      },
      restore: async (target: string) => { writes.push(`restore:${target}`); id = target; },
      rollback: async (target: string) => { writes.push(`rollback:${target}`); worker = { version: target }; },
      superseded: async () => false,
      report: () => {},
      retry: { retries: 0 },
      againAfterMs: 0
    });

    // Happy path: stagePages before watch+promote+verifyPages, then watch stops cleanly.
    await expect(deployPair('production', 'revision', makeSteps())).resolves.toBe(true);
    expect(writes).toEqual(['worker', 'stagePages', 'watch:start', 'promote', 'verifyPages:revision', 'watch:stop']);
    expect(watchAborted).toBe(true);

    // When stagePages fails, production Pages was not touched so only the Worker rolls back.
    writes.length = 0; worker = { version: 'before' }; id = 'old';
    await expect(deployPair('production', 'revision', makeSteps(true, false))).rejects.toThrow('preview upload failed');
    expect(writes).toEqual(['worker', 'stagePages', 'rollback:before']);

    // When a named chunk is missing after promote, watch stops, Pages restores prior, and Worker rolls back.
    writes.length = 0; worker = { version: 'before' }; id = 'old'; watchAborted = false;
    await expect(deployPair('production', 'revision', makeSteps(false, true))).rejects.toThrow('asset /assets/w-missing.js status 404');
    expect(writes).toEqual(['worker', 'stagePages', 'watch:start', 'promote', 'verifyPages:revision', 'watch:stop', 'restore:old', 'verifyPages:prior', 'rollback:before']);
    expect(watchAborted).toBe(true);
  });

  it('extracts preview deployment URLs matching the configured Pages project host', () => {
    expect(parsePagesDeployUrl(
      '✨ Deployment complete! Take a peek over at https://a1b2c3d4.windy-av-preview.pages.dev\n',
      'https://windy-av-preview.pages.dev'
    )).toBe('https://a1b2c3d4.windy-av-preview.pages.dev');
    expect(parsePagesDeployUrl(
      'https://a1b2c3d4.other-project.pages.dev',
      'https://windy-av-preview.pages.dev'
    )).toBeNull();
  });

  describe('Pages retained asset staging and deploy watcher', () => {
  const makeDist = async (assets: Record<string, string>) => {
    const dir = await temp.dir();
    mkdirSync(join(dir, 'assets'), { recursive: true });
    writeFileSync(join(dir, 'index.html'), '<html></html>');
    for (const [name, content] of Object.entries(assets)) writeFileSync(join(dir, 'assets', name), content);
    return dir;
  };

  it('copies hashed assets from recent live releases, drops releases older than maxPriorReleases, and writes root assets-manifest.json', async () => {
    const distDir = await makeDist({ 'w-new.js': 'new-code', 'w-shared.js': 'shared-code', 'w-new.js.map': 'map' });
    const liveFiles: Record<string, string> = {
      [`/${ASSETS_MANIFEST_PATH}`]: JSON.stringify({
        releases: [
          { revision: 'rev-3', assets: ['w-r3.js', 'w-shared.js'] },
          { revision: 'rev-2', assets: ['w-r2.js'] },
          { revision: 'rev-1', assets: ['w-r1.js'] }
        ]
      }),
      '/assets/w-r3.js': 'r3-code',
      '/assets/w-r2.js': 'r2-code',
      '/assets/w-r1.js': 'r1-code'
    };
    const fetchImpl = vi.fn<typeof fetch>(async input => {
      const pathname = new URL(String(input)).pathname;
      const body = liveFiles[pathname];
      return body !== undefined
        ? new Response(body, { headers: { 'content-type': pathname.endsWith('.json') ? 'application/json' : 'application/javascript' } })
        : new Response('not found', { status: 404 });
    });

    const result = await stageRetainedAssets({
      distDir,
      revision: 'rev-4',
      liveOrigin: 'https://windy-av-preview.pages.dev',
      fetchImpl,
      maxPriorReleases: 2
    });

    expect(result).toEqual({ baseFiles: 4, copied: 2, totalFiles: 7, retainedReleases: 2 });
    expect(readFileSync(join(distDir, 'assets/w-r3.js'), 'utf8')).toBe('r3-code');
    expect(readFileSync(join(distDir, 'assets/w-r2.js'), 'utf8')).toBe('r2-code');
    // rev-1 was dropped because maxPriorReleases is 2.
    expect(existsSync(join(distDir, 'assets/w-r1.js'))).toBe(false);
    // w-shared.js already existed locally and was not re-downloaded.
    expect(fetchImpl.mock.calls.some(([url]) => String(url).includes('w-shared.js'))).toBe(false);
    // Manifest is at root (outside /assets/ so it is not served immutable) and excludes .map files.
    const manifest = JSON.parse(readFileSync(join(distDir, ASSETS_MANIFEST_PATH), 'utf8'));
    expect(manifest).toEqual({
      releases: [
        { revision: 'rev-4', assets: ['w-new.js', 'w-shared.js'] },
        { revision: 'rev-3', assets: ['w-r3.js', 'w-shared.js'] },
        { revision: 'rev-2', assets: ['w-r2.js'] }
      ]
    });
    expect(RETAINED_ASSET_RELEASES).toBe(3);
    expect(PAGES_MAX_FILES).toBe(20_000);
  });

  it('bootstraps live asset retention from HTML and JS modules when assets-manifest.json does not exist yet', async () => {
    const distDir = await makeDist({ 'w-new.js': 'new-code' });
    const fetchImpl = vi.fn<typeof fetch>(async input => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === `/${ASSETS_MANIFEST_PATH}`) return new Response('not found', { status: 404 });
      if (pathname === '/') return new Response('<meta name="build-deployment" content="rev-old" /><script src="/assets/m-old.js"></script>');
      if (pathname === '/launches') return new Response('<script src="/assets/l-old.js"></script>');
      if (pathname === '/v2/') return new Response('<script src="/assets/w-old.js"></script>');
      if (pathname === '/v2/precache.json') return new Response(JSON.stringify({ urls: ['/v2/index.html', '/assets/s-old.css'] }), { headers: { 'content-type': 'application/json' } });
      if (pathname === '/assets/m-old.js') return new Response('import"./m-chunk.js";');
      if (pathname === '/assets/m-chunk.js') return new Response('chunk');
      if (pathname === '/assets/l-old.js') return new Response('launch');
      if (pathname === '/assets/w-old.js') return new Response('v2');
      if (pathname === '/assets/s-old.css') return new Response('css');
      return new Response('not found', { status: 404 });
    });

    const result = await stageRetainedAssets({
      distDir,
      revision: 'rev-new',
      liveOrigin: 'https://windy-av-preview.pages.dev',
      fetchImpl
    });

    expect(result.copied).toBe(5);
    expect(existsSync(join(distDir, 'assets/m-chunk.js'))).toBe(true);
    expect(existsSync(join(distDir, 'assets/s-old.css'))).toBe(true);
    const manifest = JSON.parse(readFileSync(join(distDir, ASSETS_MANIFEST_PATH), 'utf8'));
    expect(manifest.releases[1]).toEqual({
      revision: 'rev-old',
      assets: ['l-old.js', 'm-chunk.js', 'm-old.js', 's-old.css', 'w-old.js']
    });
  });

  it('falls back cleanly when assets-manifest.json or /v2/precache.json contains malformed JSON', async () => {
    const distDir = await makeDist({ 'w-new.js': 'new-code' });
    const fetchImpl = vi.fn<typeof fetch>(async input => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === `/${ASSETS_MANIFEST_PATH}`) return new Response('{truncated', { headers: { 'content-type': 'application/json' } });
      if (pathname === '/') return new Response('<meta name="build-deployment" content="rev-old" /><script src="/assets/m-old.js"></script>');
      if (pathname === '/launches') return new Response('not found', { status: 404 });
      if (pathname === '/v2/') return new Response('not found', { status: 404 });
      if (pathname === '/v2/precache.json') return new Response('{bad-json', { headers: { 'content-type': 'application/json' } });
      if (pathname === '/assets/m-old.js') return new Response('export const x = 1;');
      return new Response('not found', { status: 404 });
    });

    const result = await stageRetainedAssets({
      distDir,
      revision: 'rev-new',
      liveOrigin: 'https://windy-av-preview.pages.dev',
      fetchImpl
    });

    expect(result.copied).toBe(1);
    expect(existsSync(join(distDir, 'assets/m-old.js'))).toBe(true);
  });

  it('drops older retained releases to stay within maxPagesFiles and rejects a base build over the limit', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const distDir = await makeDist({ 'w-new.js': 'new' });
      const fetchImpl = vi.fn<typeof fetch>(async input => {
        const pathname = new URL(String(input)).pathname;
        if (pathname === `/${ASSETS_MANIFEST_PATH}`) {
          return new Response(JSON.stringify({
            releases: [
              { revision: 'rev-2', assets: ['w-r2.js'] },
              { revision: 'rev-1', assets: ['w-r1a.js', 'w-r1b.js'] }
            ]
          }), { headers: { 'content-type': 'application/json' } });
        }
        return new Response('ok', { headers: { 'content-type': 'application/javascript' } });
      });
      // baseFiles = 2 (index.html + w-new.js), +1 for manifest = 3; maxPagesFiles = 4 leaves room for 1 retained file (rev-2), dropping rev-1.
      const result = await stageRetainedAssets({
        distDir,
        revision: 'rev-3',
        liveOrigin: 'https://windy-av-preview.pages.dev',
        fetchImpl,
        maxPagesFiles: 4
      });
      expect(result).toEqual({ baseFiles: 2, copied: 1, totalFiles: 4, retainedReleases: 1 });
      expect(existsSync(join(distDir, 'assets/w-r2.js'))).toBe(true);
      expect(existsSync(join(distDir, 'assets/w-r1a.js'))).toBe(false);

      await expect(stageRetainedAssets({
        distDir,
        revision: 'rev-3',
        liveOrigin: null,
        maxPagesFiles: 2
      })).rejects.toThrow(/exceeding the 2-file limit/);
    } finally { vi.restoreAllMocks(); }
  });

  it('polls / and /v2/ through a deploy switch and records zero 404s when old and new chunks stay reachable, and records 404s when a chunk is missing', async () => {
    const abort = new AbortController();
    let tick = 0;
    const okFetch = vi.fn<typeof fetch>(async input => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/') {
        tick++;
        if (tick >= 3) abort.abort();
        // Simulates old -> new -> brief flip back to old -> new across ticks.
        const rev = tick === 2 ? 'new' : 'old';
        return new Response(`<meta name="build-deployment" content="${rev}" /><script src="/assets/m-${rev}.js"></script>`);
      }
      if (pathname === '/v2/') {
        const rev = tick >= 2 ? 'new' : 'old';
        return new Response(`<meta name="build-deployment" content="${rev}" /><script src="/assets/w-${rev}.js"></script>`);
      }
      return new Response('', { status: 200, headers: { 'content-type': 'application/javascript' } });
    });

    const clean = await watchPagesAssets({
      origins: ['https://www.windmark.app'],
      intervalMs: 1,
      signal: abort.signal,
      fetchImpl: okFetch
    });
    expect(clean.polls).toBeGreaterThanOrEqual(2);
    expect(clean.assetChecks).toBeGreaterThanOrEqual(4);
    expect(clean.failures).toEqual([]);

    // When a chunk named by /v2/ returns 404, watchPagesAssets records the failure.
    const abortFail = new AbortController();
    const failFetch = vi.fn<typeof fetch>(async input => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/') return new Response('<script src="/assets/m-ok.js"></script>');
      if (pathname === '/v2/') return new Response('<script src="/assets/w-gone.js"></script>');
      if (pathname === '/assets/w-gone.js') {
        abortFail.abort();
        return new Response('not found', { status: 404 });
      }
      return new Response('', { status: 200, headers: { 'content-type': 'application/javascript' } });
    });
    const broken = await watchPagesAssets({
      origins: ['https://www.windmark.app'],
      intervalMs: 1,
      signal: abortFail.signal,
      fetchImpl: failFetch
    });
    expect(broken.failures).toEqual([
      expect.objectContaining({ url: 'https://www.windmark.app/assets/w-gone.js', status: 404 })
    ]);
  });
  });

  it('declares Referrer-Policy: strict-origin-when-cross-origin in apps/preview/public/_headers', () => {
    const headers = readFileSync(new URL('../apps/preview/public/_headers', import.meta.url), 'utf8');
    expect(headers).toMatch(/^ {2}Referrer-Policy: strict-origin-when-cross-origin$/m);
    expect(headers).not.toMatch(/Referrer-Policy:\s*no-referrer\b/i);
  });

  it.each([
    ['no policy', ''], ['framing allowed', "connect-src https://api.example"], ['another API', "connect-src 'self' https://api-staging.example; frame-ancestors 'none'"]
  ])('rejects HTML served with %s', async (_name, csp) => {
    await expect(verify(vi.fn<typeof fetch>(async () => html(marker, csp)))).rejects.toThrow(/Content-Security-Policy/);
  });

  it.each([
    ['missing Referrer-Policy', null], ['no-referrer', 'no-referrer'], ['unsafe-url', 'unsafe-url']
  ])('rejects HTML served with %s', async (_name, referrerPolicy) => {
    await expect(verify(vi.fn<typeof fetch>(async () => html(marker, policy, referrerPolicy)))).rejects.toThrow(/Referrer-Policy/);
  });

  it('rejects hashed assets served without immutable caching', async () => {
    await expect(verify(page(marker, 'public, max-age=0, must-revalidate'))).rejects.toThrow(/immutable/);
  });

  it('rejects stale, missing, quoted-mismatched and failed responses', async () => {
    for (const [body, status, message] of [
      [`<meta ${deploymentMarker(`${'b'.repeat(40)}-12345-1`)} />`, 200, /does not contain/], // stale commit
      [`<meta ${deploymentMarker(`${'a'.repeat(40)}-12344-1`)} />`, 200, /does not contain/], // same commit, older run
      ['<meta name="build-deployment" content="" />', 200, /does not contain/],
      ['unavailable', 503, /status 503/]
    ] as const) await expect(verify(async () => new Response(body, { status }))).rejects.toThrow(message);
  });

  it('retries a transient stale response and then succeeds', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response('<meta name="build-deployment" content="stale" />'))
      .mockResolvedValueOnce(html(marker)).mockResolvedValueOnce(immutable());
    await expect(verify(fetchImpl, { retries: 1, delayMs: 0 })).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('rejects identifiers that are not commit-run-attempt values', () => {
    for (const id of ['main', 'a'.repeat(40)]) expect(() => deploymentMarker(id)).toThrow(/commit SHA, run ID and run attempt/);
  });

  it('retries a transient connection failure and reports exhausted retries', async () => {
    const fetchImpl = vi.fn()
      .mockRejectedValueOnce(new TypeError('connection reset'))
      .mockResolvedValueOnce(html(marker)).mockResolvedValueOnce(immutable());
    await expect(verify(fetchImpl, { retries: 1, delayMs: 0 })).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    const failing = vi.fn().mockRejectedValue(new TypeError('connection reset'));
    await expect(verify(failing, { retries: 1, delayMs: 0 })).rejects.toThrow(/Pages revision verification failed: connection reset/);
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it.each(['headers', 'body'])('aborts stalled %s and retries with a fresh deadline', async stage => {
    let stalledSignal: AbortSignal;
    const fetchImpl = vi.fn<typeof fetch>().mockImplementationOnce(async (_url, init) => {
      stalledSignal = init!.signal!;
      if (stage === 'headers') {
        return new Promise<Response>((_resolve, reject) => {
          stalledSignal.addEventListener('abort', () => reject(stalledSignal.reason), { once: true });
        });
      }
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('<html>'));
          stalledSignal.addEventListener('abort', () => controller.error(stalledSignal.reason), { once: true });
        }
      }));
    }).mockImplementationOnce(async (_url, init) => {
      expect(init!.signal).not.toBe(stalledSignal);
      expect([stalledSignal.aborted, init!.signal!.aborted]).toEqual([true, false]);
      return html(marker);
    }).mockImplementationOnce(async () => immutable());
    await expect(verify(fetchImpl, { retries: 1, delayMs: 0, timeoutMs: 20 })).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
});

it('lists exact model-specific hour batches and UTC times, including gaps and omitted nights', () => {
  const report = forecastPlanReport({ model: DEFAULT_MODEL, cycle: '2026-11-03T00:00:00.000Z', groups: [[7, 8], [12, 16]] }, DEFAULT_MODEL);
  expect(report.shards).toEqual([{ id: 0, hours: 'f007, f008' }, { id: 1, hours: 'f012, f016' }]);
  expect(report.summary).toContain('2026-11-03T16:00:00.000Z');
  expect(report.summary).not.toContain('f001');
  expect(forecastPlanReport(null, DEFAULT_MODEL)).toEqual({ shards: [], summary: expect.stringContaining('already published') });
});

describe('API deployment', () => {
  const live = 'aaaaaaaa-0000-4000-8000-000000000000';
  it('reads the version taking all traffic from wrangler deployments status', () => {
    const status = (versions: unknown) => `pnpm banner\n${JSON.stringify({ id: 'd', source: 'wrangler', versions }, null, 2)}`;
    expect(liveWorker(status([{ version_id: live, percentage: 100 }]))).toEqual({ version: live });
    expect(liveWorker(status([{ version_id: live, percentage: 60 }, { version_id: 'b', percentage: 40 }]))).toBe('unknown');
    expect(liveWorker('✘ [ERROR] The Worker windy-av-api-staging has no deployments.')).toBe('first-deploy');
    // A Worker not created yet fails earlier, in Cloudflare's deployments lookup.
    expect(liveWorker('✘ [ERROR] A request to the Cloudflare API (/accounts/a/workers/scripts/windy-av-api/deployments) failed.\n\n  This Worker does not exist on your account. [code: 10007]')).toBe('first-deploy');
    expect(liveWorker('not json')).toBe('unknown');
    // pnpm prints its engine warning on standard output, braces and all, ahead of the JSON.
    const warned = ` WARN  Unsupported engine: wanted: {"node":"22.23.4"} (current: {"node":"v22.19.0","pnpm":"10.34.9"})\n${status([{ version_id: live, percentage: 100 }]).split('\n').slice(1).join('\n')}`;
    expect(liveWorker(warned)).toEqual({ version: live });
  });

  function steps(verify: Array<'pass' | 'fail'>, previous: LiveWorker = { version: live }, rollbackFails = false) {
    const calls: string[] = [];
    return { calls, steps: {
      live: async () => previous,
      available: async (required: boolean) => { calls.push(`available:${required}`); return new Map<string, string | undefined>(); },
      deploy: async () => { calls.push('deploy'); },
      verify: async () => { const outcome = verify.shift() ?? 'pass'; calls.push(`verify:${outcome}`); if (outcome === 'fail') throw new Error('lost gfs'); },
      rollback: async (version: string) => { calls.push(`rollback:${version}`); if (rollbackFails) throw new Error('healthz not ready'); },
      againAfterMs: 0
    } };
  }

  it('checks a failure again before judging, and rolls back to the recorded version when it holds', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {});
    const once = steps(['fail', 'pass']);
    await deployApi('staging', once.steps);
    expect(once.calls).toEqual(['available:false', 'deploy', 'verify:fail', 'verify:pass']);
    const twice = steps(['fail', 'fail']);
    await expect(deployApi('production', twice.steps)).rejects.toThrow('lost gfs');
    expect(twice.calls).toEqual(['available:true', 'deploy', 'verify:fail', 'verify:fail', `rollback:${live}`]);
    // A first deploy has nothing to roll back to, and production may deploy without a catalog.
    const first = steps(['fail', 'fail'], 'first-deploy');
    await expect(deployApi('production', first.steps)).rejects.toThrow('lost gfs');
    expect(first.calls).toEqual(['available:false', 'deploy', 'verify:fail', 'verify:fail']);
    vi.restoreAllMocks();
  });

  it('refuses a production deploy whose live version cannot be read; staging goes on without one', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const production = steps([], 'unknown');
    await expect(deployApi('production', production.steps)).rejects.toThrow('no single live Worker version');
    expect(production.calls).toEqual([]);
    const staging = steps([], 'unknown');
    await deployApi('staging', staging.steps);
    expect(staging.calls).toEqual(['available:false', 'deploy', 'verify:pass']);
    vi.restoreAllMocks();
  });

  it('logs why the check failed and reports both errors when the rollback fails too', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = steps(['fail', 'fail'], { version: live }, true);
    const thrown = await deployApi('production', failing.steps).catch((caught: unknown) => caught);
    expect(thrown).toBeInstanceOf(AggregateError);
    expect((thrown as AggregateError).errors.map(item => (item as Error).message)).toEqual(['lost gfs', 'healthz not ready']);
    expect(error.mock.calls.flat().join('\n')).toMatch(/failed twice: lost gfs[\s\S]*rolling the Worker back[\s\S]*rollback failed: healthz not ready/);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
});

describe('MCP and Tiles origins and secrets staging', () => {
  it('is each environment\'s custom domain', () => {
    expect(mcpOrigin('production')).toBe('https://mcp.windmark.app');
    expect(mcpOrigin('staging')).toBe('https://mcp-staging.windmark.app');
    expect(tilesOrigin('production')).toBe('https://tiles.windmark.app');
    expect(tilesOrigin('staging')).toBe('https://tiles-staging.windmark.app');
  });

  it('stages non-empty satellite secrets in a 0600 JSON file, strips them from child env, and deletes the file in finally', async () => {
    await withTilesSecrets({ PATH: '/usr/bin', MAPTILER_API_KEY: '  ' }, async (args, childEnv) => {
      expect(args).toEqual([]);
      expect(childEnv.MAPTILER_API_KEY).toBeUndefined();
      expect(childEnv.PATH).toBe('/usr/bin');
    });

    let stagedPath = '';
    await expect(withTilesSecrets({
      PATH: '/usr/bin',
      MAPBOX_ACCESS_TOKEN: 'mb-secret',
      MAPTILER_API_KEY: 'mt-secret',
      LINZ_API_KEY: 'linz-secret',
      CDSE_WMTS_INSTANCE_ID: ''
    }, async (args, childEnv) => {
      expect(args[0]).toBe('--secrets-file');
      stagedPath = args[1]!;
      expect(statSync(stagedPath).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(stagedPath, 'utf8'))).toEqual({
        MAPBOX_ACCESS_TOKEN: 'mb-secret',
        MAPTILER_API_KEY: 'mt-secret',
        LINZ_API_KEY: 'linz-secret'
      });
      expect(childEnv.MAPBOX_ACCESS_TOKEN).toBeUndefined();
      expect(childEnv.MAPTILER_API_KEY).toBeUndefined();
      expect(childEnv.LINZ_API_KEY).toBeUndefined();
      throw new Error('boom');
    })).rejects.toThrow('boom');
    expect(existsSync(stagedPath)).toBe(false);
  });
});

describe('MCP deploy', () => {
  const steps = (verify: () => Promise<void>, live: LiveWorker = { version: 'v1' }) => {
    const calls: string[] = [];
    return { calls, steps: { live: async () => live, deploy: async () => { calls.push('deploy'); }, verify, rollback: async (version: string) => { calls.push(`rollback ${version}`); }, againAfterMs: 0 } };
  };

  // The live version before a deploy, then the one it left live.
  const wentLive = () => { let reads = 0; return async (): Promise<LiveWorker> => ({ version: reads++ ? 'v2' : 'v1' }); };

  it('rolls a failed check back, warns and stays green', async () => {
    const { calls, steps: failing } = steps(async () => { throw new Error('tools missing: point'); });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const output = join(await temp.dir(), 'output');
    vi.stubEnv('GITHUB_OUTPUT', output);
    await expect(deployMcp('production', failing)).resolves.toBe(false);
    expect(calls).toEqual(['deploy', 'rollback v1']);
    expect(readFileSync(output, 'utf8')).toBe('mcp_failed=tools missing: point\n');
    expect(log).toHaveBeenCalledWith('::warning title=MCP Worker deploy failed::tools missing: point');
    const unknown = steps(async () => {}, 'unknown');
    await expect(deployMcp('production', unknown.steps)).resolves.toBe(false);
    expect(unknown.calls).toEqual([]);
    await expect(deployMcp('staging', steps(async () => {}).steps)).resolves.toBe(true);
    expect(readFileSync(output, 'utf8')).toContain('mcp_deployed=true\n');
    // A deploy that failed after going live (a custom domain it could not attach) is checked, rolled back and reported.
    const { calls: domainCalls, steps: domain } = steps(async () => { throw new Error('fetch failed'); });
    await expect(deployMcp('production', { ...domain, live: wentLive(), deploy: async () => { domainCalls.push('deploy'); throw new Error('custom domain: no zone access'); } })).resolves.toBe(false);
    expect(domainCalls).toEqual(['deploy', 'rollback v1']);
    expect(readFileSync(output, 'utf8')).toContain('mcp_failed=custom domain: no zone access\n');
    // Also when the check passes: the unchecked deploy does not stay live.
    const { calls: passCalls, steps: passing } = steps(async () => {});
    await expect(deployMcp('production', { ...passing, live: wentLive(), deploy: async () => { passCalls.push('deploy'); throw new Error('100% failed'); } })).resolves.toBe(false);
    expect(passCalls).toEqual(['deploy', 'rollback v1']);
    expect(readFileSync(output, 'utf8')).toContain('mcp_failed=100% failed\n');
    // A rollback that fails after a failed deploy is what the warning names.
    const { steps: stuck } = steps(async () => {});
    await expect(deployMcp('production', { ...stuck, live: wentLive(), deploy: async () => { throw new Error('domain'); }, rollback: async () => { throw new Error('rollback refused'); } })).resolves.toBe(false);
    expect(readFileSync(output, 'utf8')).toContain('the rollback to v1 failed (Error: rollback refused)');
    // A deploy that failed before going live is reported at once: nothing to check or roll back.
    const { calls: earlyCalls, steps: early } = steps(async () => { throw new Error('unreached'); });
    await expect(deployMcp('production', { ...early, deploy: async () => { earlyCalls.push('deploy'); throw new Error('auth failed'); } })).resolves.toBe(false);
    expect(earlyCalls).toEqual(['deploy']);
    expect(readFileSync(output, 'utf8')).toContain('mcp_failed=auth failed\n');
    for (const live of ['first-deploy', 'unknown'] as const) {
      const { calls: firstCalls, steps: first } = steps(async () => { throw new Error('unreached'); }, live);
      const reads = [live === 'first-deploy' ? live : { version: 'v1' } as const, live];
      await expect(deployMcp('staging', { ...first, live: async () => reads.shift()!, deploy: async () => { firstCalls.push('deploy'); throw new Error(`no token ${live}`); } })).resolves.toBe(false);
      expect(firstCalls).toEqual(['deploy']);
      expect(readFileSync(output, 'utf8')).toContain(`mcp_failed=no token ${live}\n`);
    }
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
});

it('sets AV_WEB_ANALYTICS only for production Pages builds', () => {
  const prod = pagesBuildEnv('production', 'https://api.example.com', 'rev-1', {});
  expect(prod[ANALYTICS_ENV]).toBe('1');
  expect(prod.AV_API_BASE).toBe('https://api.example.com');
  expect(prod.VITE_BUILD_REVISION).toBe('rev-1');

  const staging = pagesBuildEnv('staging', 'https://api-staging.example.com', 'rev-2', { [ANALYTICS_ENV]: '1' });
  expect(staging[ANALYTICS_ENV]).toBeUndefined();
});

it('routes API staging and production on windmark.app custom domains while keeping workers.dev active', () => {
  const wrangler = JSON.parse(readFileSync(new URL('../apps/api/wrangler.json', import.meta.url), 'utf8'));
  expect(wrangler.env.staging.routes).toEqual([{ pattern: 'api-staging.windmark.app', custom_domain: true }]);
  expect(wrangler.env.staging.workers_dev).toBe(true);
  expect(wrangler.env.production.routes).toEqual([{ pattern: 'api.windmark.app', custom_domain: true }]);
  expect(wrangler.env.production.workers_dev).toBe(true);
});

it('promotes a release over a live page built for the old API host and checks rollback against that host', async () => {
  const oldApi = 'https://windy-av-api-production.jdorrance.workers.dev';
  const newApi = 'https://api.windmark.app';
  const priorRev = `${'a'.repeat(40)}-1-1`, nextRev = `${'b'.repeat(40)}-2-1`;
  let liveRev = priorRev, liveApi = oldApi;
  const pageFetch: typeof fetch = async url => {
    if (String(url).endsWith('/assets/app.js')) {
      return new Response('console.log(1)', { headers: { 'content-type': 'application/javascript', 'cache-control': 'public, max-age=31536000, immutable' } });
    }
    return new Response(`<meta name="build-deployment" content="${liveRev}" /><script src="/assets/app.js"></script>`, {
      headers: {
        'content-security-policy': `default-src 'self'; connect-src 'self' ${liveApi} https://tiles.openfreemap.org; frame-ancestors 'none'`,
        'referrer-policy': 'strict-origin-when-cross-origin'
      }
    });
  };
  let worker: LiveWorker = { version: 'before' }, id: string | null = 'old', priorApi = newApi;
  const checked: Array<[string, string, boolean]> = [];
  const promoted = await deployPair('production', nextRev, {
    live: async () => worker,
    available: async () => new Map(),
    pages: async () => ({ url: 'https://site.pages.dev', id, revision: liveRev, latest: undefined }),
    revision: async () => {
      const prior = await readPriorPage('https://site.pages.dev', newApi, pageFetch);
      priorApi = prior.apiBaseUrl;
      return prior.revision;
    },
    workerVersion: async () => JSON.stringify({ id: 'candidate', resources: { bindings: [{ name: 'AV_DEPLOYMENT_ID', type: 'plain_text', text: nextRev }] } }),
    deploy: async () => { worker = { version: 'candidate' }; return 'candidate'; },
    verify: async () => {},
    compatible: async (rev, local) => {
      const api = local ? newApi : priorApi;
      checked.push([rev, api, local]);
      // Live shell only answers on the API host it was built with.
      if (!local && api !== oldApi) throw new Error('Timed out waiting for API');
    },
    promote: async () => { id = 'new'; liveRev = nextRev; liveApi = newApi; },
    verifyPages: async rev => {
      await verifyPagesRevision({
        url: 'https://site.pages.dev/', expectedDeploymentId: rev,
        apiBaseUrl: rev === nextRev ? newApi : priorApi, fetchImpl: pageFetch, retries: 0
      });
    },
    restore: async target => { id = target; liveRev = priorRev; liveApi = oldApi; },
    rollback: async target => { worker = { version: target }; },
    superseded: async () => false, report: () => {}, retry: { retries: 0 }, againAfterMs: 0
  });
  expect(promoted).toBe(true);
  expect(checked).toEqual([[nextRev, newApi, true], [priorRev, oldApi, false], [priorRev, oldApi, false]]);
});

it('digests the Worker bundle with its config, Wrangler and airspace, leaving out source maps and the README', async () => {
  const dir = await temp.dir();
  writeFileSync(join(dir, 'index.js'), 'code'); writeFileSync(join(dir, 'index.js.map'), 'map'); writeFileSync(join(dir, 'README.md'), 'readme');
  const first = await apiCode(dir, '{}', '4.0.0');
  writeFileSync(join(dir, 'index.js.map'), 'other map'); writeFileSync(join(dir, 'README.md'), 'other readme');
  expect(await apiCode(dir, '{}', '4.0.0')).toBe(first);
  const changed = [await apiCode(dir, '{"a":1}', '4.0.0'), await apiCode(dir, '{}', '4.0.1'), await apiCode(dir, '{}', '4.0.0', 'https://site/airspace/a')];
  writeFileSync(join(dir, 'chunk.js'), 'more');
  changed.push(await apiCode(dir, '{}', '4.0.0'));
  expect(new Set([first, ...changed]).size).toBe(5);
});

it('reads the newest Worker version from the list Wrangler prints after its banner', () => {
  const version = (id: string, created: string) => ({ id, metadata: { created_on: created } });
  const output = ` ⛅️ wrangler 4.156.0\n────\n${JSON.stringify([version('b', '2027-01-01T17:00:00Z'), version('c', '2027-01-01T18:00:00Z'), version('a', '2027-01-01T16:00:00Z')], null, 2)}\n`;
  expect(newestVersion(output)).toBe('c');
  expect(() => newestVersion('no versions')).toThrow();
});

describe('local API scan of the built site', () => {
  async function site(files: Record<string, string>): Promise<string> {
    const dir = await temp.dir();
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(dir, name, '..'), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    return dir;
  }

  it('passes a site built with AV_API_BASE', async () => {
    await expect(assertNoLocalApi(await site({ 'index.html': '<p>', 'v2/assets/main.js': 'fetch("https://api.windmark.app")' }), 'https://api.windmark.app')).resolves.toBeUndefined();
  });

  it('fails a site whose app or headers still call localhost:8787, naming each file', async () => {
    const dir = await site({ '_headers': 'connect-src http://localhost:8787', 'v2/assets/main.js': 'fetch("http://localhost:8787/v1")', 'assets/ok.js': '' });
    const error = await assertNoLocalApi(dir, 'https://api.windmark.app').then(() => null, (failure: unknown) => String(failure));
    expect(error).toContain('built with AV_API_BASE=https://api.windmark.app');
    expect(error?.split('\n').slice(1)).toEqual(['_headers: "connect-src http://localhost:8787"', 'v2/assets/main.js: "fetch(\\"http://localhost:8787/v1\\")"']);
  });

  it('ignores the literal in source maps', async () => {
    await expect(assertNoLocalApi(await site({ 'assets/main.js': '', 'assets/main.js.map': '{"sourcesContent":["?? \'http://localhost:8787\'"]}', 'v2/assets/w.js.map': 'ws://localhost:8787' }), 'https://api.windmark.app')).resolves.toBeUndefined();
  });
});
