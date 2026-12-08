// Records the build a forecast run committed, for the series workflow to copy.

import { appendFileSync } from 'node:fs';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as z from 'zod';
import { environmentSchema, getProduct } from '@av/contracts/models';
import { BUILD_ID_PATTERN } from './workflow-env.js';

const PUBLICATION_LIMIT = 64 * 1024;
const publicationSchema = z.object({ status: z.literal('committed'), buildId: z.string().regex(BUILD_ID_PATTERN) });

/** The build id under `root/builds/model` whose publication.json records a commit, when there is one. */
export async function readCommittedBuild(root: string, model: string): Promise<string | undefined> {
  let names: string[];
  try { names = await readdir(join(root, 'builds', model)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  const found: string[] = [];
  for (const name of names) {
    if (!BUILD_ID_PATTERN.test(name)) continue;
    const path = join(root, 'builds', model, name, 'publication.json');
    let body: string;
    try {
      const file = await stat(path);
      if (file.size > PUBLICATION_LIMIT) throw new Error('publication.json is too large');
      body = await readFile(path, 'utf8');
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    const parsed = publicationSchema.safeParse(JSON.parse(body));
    if (parsed.success && parsed.data.buildId === name) found.push(name);
  }
  if (found.length > 1) throw new Error('More than one committed publication');
  return found[0];
}

/** Writes `root/published.json` for the committed build and returns its id. */
export async function recordPublishedBuild(root: string, model: string, environment: string): Promise<string | undefined> {
  if (getProduct(model) === undefined) throw new Error('Unknown forecast model');
  environmentSchema.parse(environment);
  const buildId = await readCommittedBuild(root, model);
  if (!buildId) return undefined;
  await writeFile(join(root, 'published.json'), JSON.stringify({ model, environment, buildId }));
  return buildId;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const output = process.env.GITHUB_OUTPUT, model = process.env.MODEL, environment = process.env.TARGET_ENV;
  if (!output || !model || !environment) throw new Error('MODEL, TARGET_ENV and GITHUB_OUTPUT are required');
  const buildId = await recordPublishedBuild('output', model, environment);
  appendFileSync(output, `build-id=${buildId ?? ''}\n`);
}
