import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';

export const publishedArtifactPattern = /^forecast-published-[a-z0-9-]+$/;
export const rollbackArtifactPattern = /^maintenance-rollback-[1-9]\d{0,19}$/;

export function isArchiveTriggerArtifact(name: string): boolean {
  return publishedArtifactPattern.test(name) || rollbackArtifactPattern.test(name);
}

/** download-artifact v8 extracts a single match at the destination and multiple matches in named directories, per pattern. */
export async function readDispatchReceipts(dir: string, listed: string, limit: number): Promise<{ name: string; body: unknown }[]> {
  const names = z.array(z.string().refine(isArchiveTriggerArtifact)).parse(JSON.parse(listed));
  const entries: { name: string; body: unknown }[] = [];
  for (const [pattern, filename] of [[publishedArtifactPattern, 'published.json'], [rollbackArtifactPattern, 'maintenance.json']] as const) {
    const matches = names.filter(name => pattern.test(name));
    for (const name of matches) {
      const path = join(dir, matches.length === 1 ? '' : name, filename);
      if ((await stat(path)).size > limit) throw new Error(`${filename} is too large`);
      entries.push({ name, body: JSON.parse(await readFile(path, 'utf8')) });
    }
  }
  return entries;
}
