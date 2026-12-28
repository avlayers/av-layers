import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import { environmentSchema, getProduct } from '@av/contracts/models';

export const isPublishedArtifact = (name: string) => /^forecast-published-[a-z0-9-]+$/.test(name);
export const isRollbackArtifact = (name: string) => /^maintenance-rollback-[1-9]\d{0,19}$/.test(name);
export const isArchiveTriggerArtifact = (name: string) => isPublishedArtifact(name) || isRollbackArtifact(name);

export const receiptModel = z.string().refine(model => getProduct(model) !== undefined, 'Unknown forecast model');
const publishedSchema = z.object({ model: receiptModel, environment: environmentSchema, buildId: z.unknown().optional() });

/** Archive triggers need the model and environment. Copy jobs also require a pinned build. */
export function publishedReceipt({ name, body }: { name: string; body: unknown }) {
  const receipt = publishedSchema.parse(body);
  if (name !== `forecast-published-${receipt.model}`) throw new Error('Published artifact name differs from its model');
  return receipt;
}

const artifactPage = z.object({ artifacts: z.array(z.object({ name: z.string(), expired: z.boolean() })) });
type ArtifactResponse = { ok: boolean; status: number; json(): Promise<unknown>; headers: { get(name: string): string | null } };

/** List unexpired matches in workflow-run order. */
export async function listDispatchArtifacts(
  runId: string, repo: string, token: string, matches: (name: string) => boolean,
  fetchImpl: (url: string, init: { headers: Record<string, string> }) => Promise<ArtifactResponse> = fetch
): Promise<string[]> {
  if (!/^[1-9]\d{0,19}$/.test(runId) || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || token === '') {
    throw new Error('Artifact list requires a run, a repository and a token');
  }
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  const names: string[] = [];
  let url: string | undefined = `https://api.github.com/repos/${repo}/actions/runs/${runId}/artifacts?per_page=100`;
  for (let page = 0; page < 10 && url; page++) {
    const response = await fetchImpl(url, { headers });
    if (!response.ok) throw new Error(`Artifact list failed: ${response.status}`);
    const { artifacts } = artifactPage.parse(await response.json());
    for (const artifact of artifacts) if (!artifact.expired && matches(artifact.name)) names.push(artifact.name);
    url = response.headers.get('link')?.split(',').find(part => part.includes('rel="next"'))?.match(/<([^>]+)>/)?.[1];
  }
  if (url) throw new Error('Artifact list exceeded 10 pages');
  return names;
}

/** download-artifact v8 extracts a single match at the destination and multiple matches in named directories, per pattern. */
export async function readDispatchReceipts(dir: string, listed: string, limit: number): Promise<{ name: string; body: unknown }[]> {
  const names = z.array(z.string().refine(isArchiveTriggerArtifact)).parse(JSON.parse(listed));
  const entries: { name: string; body: unknown }[] = [];
  for (const [accept, filename] of [[isPublishedArtifact, 'published.json'], [isRollbackArtifact, 'maintenance.json']] as const) {
    const matches = names.filter(accept);
    for (const name of matches) {
      const path = join(dir, matches.length === 1 ? '' : name, filename);
      if ((await stat(path)).size > limit) throw new Error(`${filename} is too large`);
      entries.push({ name, body: JSON.parse(await readFile(path, 'utf8')) });
    }
  }
  return entries;
}
