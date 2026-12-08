// Chooses the series copies a forecast run's published-build artifacts name, or one dispatched build.

import { appendFileSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as z from 'zod';
import { environmentSchema, getProduct } from '@av/contracts/models';
import { BUILD_ID_PATTERN } from './workflow-env.js';

const PUBLISHED_LIMIT = 4096;
const repoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const runPattern = /^[1-9]\d{0,19}$/;
const artifactPattern = /^forecast-published-[a-z0-9-]+$/;
const publishedSchema = z.object({
  model: z.string().refine(model => getProduct(model) !== undefined, 'Unknown forecast model'),
  environment: environmentSchema,
  buildId: z.string().regex(BUILD_ID_PATTERN, 'Invalid series build ID')
});

export interface SeriesCopy { model: string; environment: 'staging' | 'production'; buildId: string }
export interface SeriesMatrix { include: SeriesCopy[] }

/** One dispatched copy. An empty build id follows the pointer. */
export function seriesDispatchMatrix(input: { model: string; environment: string; buildId: string }): SeriesMatrix {
  if (getProduct(input.model) === undefined) throw new Error('Unknown forecast model');
  const environment = environmentSchema.parse(input.environment);
  const buildId = input.buildId === '' ? '' : z.string().regex(BUILD_ID_PATTERN, 'Invalid series build ID').parse(input.buildId);
  return { include: [{ model: input.model, environment, buildId }] };
}

/** Copies named by downloaded `forecast-published-*` artifacts. */
export function seriesCopies(entries: readonly { name: string; body: unknown }[]): SeriesMatrix {
  const include: SeriesCopy[] = [], seen = new Set<string>();
  for (const entry of entries) {
    const { model, environment, buildId } = publishedSchema.parse(entry.body);
    if (entry.name !== `forecast-published-${model}`) throw new Error('Published artifact name differs from its model');
    if (seen.has(model)) throw new Error(`Duplicate published build: ${model}`);
    seen.add(model);
    include.push({ model, environment, buildId });
  }
  return { include };
}

/** `published.json` files download-artifact wrote, one directory per artifact. */
export async function readPublishedCopies(dir: string): Promise<{ name: string; body: unknown }[]> {
  let names: string[];
  try { names = await readdir(dir); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const entries: { name: string; body: unknown }[] = [];
  for (const name of names) {
    if (!artifactPattern.test(name)) continue;
    const path = join(dir, name, 'published.json');
    const file = await stat(path);
    if (file.size > PUBLISHED_LIMIT) throw new Error('published.json is too large');
    entries.push({ name, body: JSON.parse(await readFile(path, 'utf8')) });
  }
  return entries;
}

type ArtifactResponse = { ok: boolean; status: number; json: () => Promise<unknown>; headers: { get(name: string): string | null } };

/** Unexpired `forecast-published-*` artifact names on a workflow run. */
export async function listPublishedArtifacts(runId: string, repo: string, token: string, fetchImpl: (url: string, init: { headers: Record<string, string> }) => Promise<ArtifactResponse> = fetch): Promise<string[]> {
  if (!runPattern.test(runId) || !repoPattern.test(repo) || token === '') throw new Error('Artifact list requires a run, a repository and a token');
  const names: string[] = [];
  let url: string | undefined = `https://api.github.com/repos/${repo}/actions/runs/${runId}/artifacts?per_page=100`;
  for (let page = 0; page < 10 && url; page++) {
    const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } });
    if (!response.ok) throw new Error(`Artifact list failed: ${response.status}`);
    const body = z.object({ artifacts: z.array(z.object({ name: z.string(), expired: z.boolean() })) }).parse(await response.json());
    for (const artifact of body.artifacts) if (!artifact.expired && artifactPattern.test(artifact.name)) names.push(artifact.name);
    url = response.headers.get('link')?.split(',').find(part => part.includes('rel="next"'))?.match(/<([^>]+)>/)?.[1];
  }
  if (url) throw new Error('Artifact list exceeded 10 pages');
  return names;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const output = process.env.GITHUB_OUTPUT;
  if (!output) throw new Error('GITHUB_OUTPUT is required');
  if (process.argv[2] === 'list') {
    const names = await listPublishedArtifacts(process.env.RUN_ID ?? '', process.env.GITHUB_REPOSITORY ?? '', process.env.GH_TOKEN ?? '');
    appendFileSync(output, `found=${names.length > 0}\n`);
  } else {
    const event = process.env.SERIES_EVENT;
    const matrix = event === 'workflow_dispatch'
      ? seriesDispatchMatrix({ model: process.env.MODEL ?? '', environment: process.env.TARGET_ENV ?? '', buildId: process.env.SERIES_BUILD_ID ?? '' })
      : event === 'workflow_run' ? seriesCopies(await readPublishedCopies(process.env.PUBLISHED_DIR ?? 'published')) : undefined;
    if (!matrix) throw new Error('SERIES_EVENT must be workflow_dispatch or workflow_run');
    appendFileSync(output, `matrix=${JSON.stringify(matrix)}\ncount=${matrix.include.length}\n`);
  }
}
