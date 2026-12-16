// Resolves target environments and model subsets for forecast-archive.yml across workflow_run, schedule, and workflow_dispatch.

import { appendFileSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as z from 'zod';
import { environmentSchema, getProduct } from '@av/contracts/models';

const ARTIFACT_FILE_LIMIT = 16 * 1024;
const repoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const runPattern = /^[1-9]\d{0,19}$/;
const publishedArtifactPattern = /^forecast-published-[a-z0-9-]+$/;
const rollbackArtifactPattern = /^maintenance-rollback-[1-9]\d{0,19}$/;

const publishedSchema = z.object({
  model: z.string().refine(model => getProduct(model) !== undefined, 'Unknown forecast model'),
  environment: environmentSchema
});

const maintenanceRollbackSchema = z.object({
  action: z.literal('rollback'),
  model: z.string().refine(model => getProduct(model) !== undefined, 'Unknown forecast model'),
  authority: z.object({ environment: environmentSchema }),
  rollbackOutcome: z.enum(['not-applicable', 'not-attempted', 'unconfirmed', 'confirmed']).optional(),
  activation: z.unknown().optional()
});

export interface ArchiveTarget {
  readonly environment: 'staging' | 'production';
  readonly models: string;
}

export interface ArchiveMatrix {
  readonly include: readonly ArchiveTarget[];
}

export function isArchiveTriggerArtifact(name: string): boolean {
  return publishedArtifactPattern.test(name) || rollbackArtifactPattern.test(name);
}

/** Unexpired `forecast-published-*` and `maintenance-rollback-*` artifact names on a workflow run. */
export async function listArchiveTriggerArtifacts(
  runId: string,
  repo: string,
  token: string,
  fetchImpl: (url: string, init: { headers: Record<string, string> }) => Promise<{
    ok: boolean;
    status: number;
    json: () => Promise<unknown>;
    headers: { get(name: string): string | null };
  }> = fetch
): Promise<string[]> {
  if (!runPattern.test(runId) || !repoPattern.test(repo) || token === '') {
    throw new Error('Artifact list requires a run, a repository and a token');
  }
  const names: string[] = [];
  let url: string | undefined = `https://api.github.com/repos/${repo}/actions/runs/${runId}/artifacts?per_page=100`;
  for (let page = 0; page < 10 && url; page++) {
    const response = await fetchImpl(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      }
    });
    if (!response.ok) throw new Error(`Artifact list failed: ${response.status}`);
    const body = z.object({
      artifacts: z.array(z.object({ name: z.string(), expired: z.boolean() }))
    }).parse(await response.json());
    for (const artifact of body.artifacts) {
      if (!artifact.expired && isArchiveTriggerArtifact(artifact.name)) names.push(artifact.name);
    }
    url = response.headers.get('link')?.split(',').find(part => part.includes('rel="next"'))?.match(/<([^>]+)>/)?.[1];
  }
  if (url) throw new Error('Artifact list exceeded 10 pages');
  return names;
}

export function archiveDispatchMatrix(input: { environment: string; models: string }): ArchiveMatrix {
  const environment = environmentSchema.parse(input.environment);
  const parsedModels = input.models
    .split(',')
    .map(m => m.trim())
    .filter(Boolean);
  for (const model of parsedModels) {
    if (getProduct(model) === undefined) throw new Error(`Unknown forecast model: ${model}`);
  }
  return { include: [{ environment, models: [...new Set(parsedModels)].join(',') }] };
}

export function archiveTargetsFromArtifacts(
  entries: readonly { readonly name: string; readonly body: unknown }[]
): ArchiveMatrix {
  const byEnv = new Map<'staging' | 'production', Set<string>>();
  for (const entry of entries) {
    if (publishedArtifactPattern.test(entry.name)) {
      const { model, environment } = publishedSchema.parse(entry.body);
      if (entry.name !== `forecast-published-${model}`) {
        throw new Error('Published artifact name differs from its model');
      }
      let set = byEnv.get(environment);
      if (!set) { set = new Set(); byEnv.set(environment, set); }
      set.add(model);
    } else if (rollbackArtifactPattern.test(entry.name)) {
      const parsed = maintenanceRollbackSchema.parse(entry.body);
      if (parsed.activation === undefined && parsed.rollbackOutcome !== 'unconfirmed') continue;
      const environment = parsed.authority.environment;
      let set = byEnv.get(environment);
      if (!set) { set = new Set(); byEnv.set(environment, set); }
      set.add(parsed.model);
    }
  }
  const include: ArchiveTarget[] = [];
  for (const environment of ['staging', 'production'] as const) {
    const models = byEnv.get(environment);
    if (models && models.size > 0) {
      include.push({ environment, models: [...models].sort().join(',') });
    }
  }
  return { include };
}

export async function readArchiveArtifacts(dir: string): Promise<{ name: string; body: unknown }[]> {
  let names: string[];
  try { names = await readdir(dir); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const entries: { name: string; body: unknown }[] = [];
  for (const name of names) {
    if (!isArchiveTriggerArtifact(name)) continue;
    const filename = publishedArtifactPattern.test(name) ? 'published.json' : 'maintenance.json';
    const path = join(dir, name, filename);
    const file = await stat(path);
    if (file.size > ARTIFACT_FILE_LIMIT) throw new Error(`${filename} is too large`);
    entries.push({ name, body: JSON.parse(await readFile(path, 'utf8')) });
  }
  return entries;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const output = process.env.GITHUB_OUTPUT;
  if (!output) throw new Error('GITHUB_OUTPUT is required');
  if (process.argv[2] === 'list') {
    const names = await listArchiveTriggerArtifacts(
      process.env.RUN_ID ?? '',
      process.env.GITHUB_REPOSITORY ?? '',
      process.env.GH_TOKEN ?? ''
    );
    const foundPublished = names.some(name => publishedArtifactPattern.test(name));
    const foundRollback = names.some(name => rollbackArtifactPattern.test(name));
    appendFileSync(output, `found=${names.length > 0}\nfound_published=${foundPublished}\nfound_rollback=${foundRollback}\n`);
  } else {
    const event = process.env.ARCHIVE_EVENT;
    const matrix = event === 'schedule'
      ? archiveDispatchMatrix({ environment: 'production', models: '' })
      : event === 'workflow_dispatch'
        ? archiveDispatchMatrix({ environment: process.env.TARGET_ENV ?? 'production', models: process.env.ARCHIVE_MODELS ?? '' })
        : event === 'workflow_run'
          ? archiveTargetsFromArtifacts(await readArchiveArtifacts(process.env.PUBLISHED_DIR ?? 'published'))
          : undefined;
    if (!matrix) throw new Error('ARCHIVE_EVENT must be schedule, workflow_dispatch, or workflow_run');
    appendFileSync(output, `matrix=${JSON.stringify(matrix)}\ncount=${matrix.include.length}\n`);
  }
}
