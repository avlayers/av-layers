// Resolves target environments and model subsets for forecast-archive.yml across workflow_run, schedule, and workflow_dispatch.

import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import * as z from 'zod';
import { environmentSchema, getProduct } from '@av/contracts/models';
import { isArchiveTriggerArtifact, isPublishedArtifact, isRollbackArtifact, listDispatchArtifacts, publishedReceipt, readDispatchReceipts, receiptModel } from './dispatch-receipts.js';

const ARTIFACT_FILE_LIMIT = 16 * 1024;
const maintenanceRollbackSchema = z.object({
  action: z.literal('rollback'),
  model: receiptModel,
  authority: z.object({ environment: environmentSchema, model: z.string(), runId: z.string() }),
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
  function add(environment: ArchiveTarget['environment'], model: string) {
    let set = byEnv.get(environment);
    if (!set) { set = new Set(); byEnv.set(environment, set); }
    set.add(model);
  }
  for (const entry of entries) {
    if (isPublishedArtifact(entry.name)) {
      const { model, environment } = publishedReceipt(entry);
      add(environment, model);
    } else if (isRollbackArtifact(entry.name)) {
      const parsed = maintenanceRollbackSchema.parse(entry.body);
      if (entry.name !== `maintenance-rollback-${parsed.authority.runId}` || parsed.model !== parsed.authority.model) {
        throw new Error('Rollback artifact differs from its publication authority');
      }
      if (parsed.activation === undefined && parsed.rollbackOutcome !== 'unconfirmed') continue;
      add(parsed.authority.environment, parsed.model);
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const output = process.env.GITHUB_OUTPUT;
  if (!output) throw new Error('GITHUB_OUTPUT is required');
  if (process.argv[2] === 'list') {
    const names = await listDispatchArtifacts(process.env.RUN_ID ?? '', process.env.GITHUB_REPOSITORY ?? '', process.env.GH_TOKEN ?? '', isArchiveTriggerArtifact);
    const foundPublished = names.some(isPublishedArtifact);
    const foundRollback = names.some(isRollbackArtifact);
    appendFileSync(output, `names=${JSON.stringify(names)}\nfound_published=${foundPublished}\nfound_rollback=${foundRollback}\n`);
  } else {
    const event = process.env.ARCHIVE_EVENT;
    const matrix = event === 'schedule'
      ? archiveDispatchMatrix({ environment: 'production', models: '' })
      : event === 'workflow_dispatch'
        ? archiveDispatchMatrix({ environment: process.env.TARGET_ENV ?? 'production', models: process.env.ARCHIVE_MODELS ?? '' })
        : event === 'workflow_run'
          ? archiveTargetsFromArtifacts(await readDispatchReceipts(process.env.PUBLISHED_DIR ?? 'published', process.env.ARTIFACT_NAMES ?? '', ARTIFACT_FILE_LIMIT))
          : undefined;
    if (!matrix) throw new Error('ARCHIVE_EVENT must be schedule, workflow_dispatch, or workflow_run');
    appendFileSync(output, `matrix=${JSON.stringify(matrix)}\ncount=${matrix.include.length}\n`);
  }
}
