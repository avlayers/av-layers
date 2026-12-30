// Chooses the series copies a forecast run's published-build artifacts name, or one dispatched build.

import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import * as z from 'zod';
import { environmentSchema, getProduct } from '@av/contracts/models';
import { isPublishedArtifact, listDispatchArtifacts, publishedReceipt, readDispatchReceipts } from './dispatch-receipts.js';
import { BUILD_ID_PATTERN } from './workflow-env.js';

const PUBLISHED_LIMIT = 4096;
const seriesBuildId = z.string().regex(BUILD_ID_PATTERN, 'Invalid series build ID');

export interface SeriesCopy { model: string; environment: 'staging' | 'production'; buildId: string }
export interface SeriesMatrix { include: SeriesCopy[] }

/** One dispatched copy. An empty build id follows the pointer. */
export function seriesDispatchMatrix(input: { model: string; environment: string; buildId: string }): SeriesMatrix {
  if (getProduct(input.model) === undefined) throw new Error('Unknown forecast model');
  const environment = environmentSchema.parse(input.environment);
  const buildId = input.buildId === '' ? '' : seriesBuildId.parse(input.buildId);
  return { include: [{ model: input.model, environment, buildId }] };
}

/** Copies named by downloaded `forecast-published-*` artifacts. */
export function seriesCopies(entries: readonly { name: string; body: unknown }[]): SeriesMatrix {
  const include: SeriesCopy[] = [], seen = new Set<string>();
  for (const entry of entries) {
    const { model, environment, buildId } = publishedReceipt(entry);
    if (seen.has(model)) throw new Error(`Duplicate published build: ${model}`);
    seen.add(model);
    include.push({ model, environment, buildId: seriesBuildId.parse(buildId) });
  }
  return { include };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const output = process.env.GITHUB_OUTPUT;
  if (!output) throw new Error('GITHUB_OUTPUT is required');
  if (process.argv[2] === 'list') {
    const names = await listDispatchArtifacts(process.env.RUN_ID ?? '', process.env.GITHUB_REPOSITORY ?? '', process.env.GH_TOKEN ?? '', isPublishedArtifact);
    appendFileSync(output, `names=${JSON.stringify(names)}\nfound=${names.length > 0}\n`);
  } else {
    const event = process.env.SERIES_EVENT;
    const matrix = event === 'workflow_dispatch'
      ? seriesDispatchMatrix({ model: process.env.MODEL ?? '', environment: process.env.TARGET_ENV ?? '', buildId: process.env.SERIES_BUILD_ID ?? '' })
      : event === 'workflow_run' ? seriesCopies(await readDispatchReceipts(process.env.PUBLISHED_DIR ?? 'published', process.env.ARTIFACT_NAMES ?? '', PUBLISHED_LIMIT)) : undefined;
    if (!matrix) throw new Error('SERIES_EVENT must be workflow_dispatch or workflow_run');
    appendFileSync(output, `matrix=${JSON.stringify(matrix)}\ncount=${matrix.include.length}\n`);
  }
}
