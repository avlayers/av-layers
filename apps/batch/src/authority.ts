import { environmentSchema, getProduct, type Environment } from '@av/contracts/models';
import { type ModelId } from '@av/contracts';

const issued = Symbol('serialized GitHub workflow');
export interface PublicationAuthority {
  readonly [issued]: true;
  readonly model: ModelId;
  readonly environment: Environment;
  readonly group: string;
  readonly runId: string;
}

/** Shared admission for operational commands running from the main workflow revision. */
export function workflowContext(env: NodeJS.ProcessEnv = process.env): { repository: string; revision: string } {
  const repository = env.GITHUB_REPOSITORY, revision = env.GITHUB_SHA;
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REF !== 'refs/heads/main' || !repository || !/^[\w.-]+\/[\w.-]+$/.test(repository) || !revision || !/^[a-f0-9]{40}$/.test(revision)) throw new Error('Operations require the GitHub workflow on main');
  return { repository, revision };
}

/** Operational exclusion comes from the shared workflow concurrency group, not this receipt. */
export function workflowAuthority(env: NodeJS.ProcessEnv = process.env): PublicationAuthority {
  const { repository } = workflowContext(env);
  const model = env.MODEL;
  const publisher = ['forecast', 'maintenance'].some(name => env.GITHUB_WORKFLOW_REF === `${repository}/.github/workflows/${name}.yml@refs/heads/main`);
  const target = environmentSchema.safeParse(env.TARGET_ENV);
  if (!publisher || !/^\d+$/.test(env.GITHUB_RUN_ID ?? '') || !target.success || !model || !getProduct(model)) {
    throw new Error('Publication mutations require the serialized forecast or maintenance workflow on main');
  }
  const environment = target.data;
  return { [issued]: true, model, environment, group: `forecast-${environment}-${model}`, runId: env.GITHUB_RUN_ID! };
}

/** Series copy admits the forecast-series workflow and returns no publication receipt. */
export function seriesWorkflowAuthority(env: NodeJS.ProcessEnv = process.env): void {
  const { repository } = workflowContext(env);
  const series = env.GITHUB_WORKFLOW_REF === `${repository}/.github/workflows/forecast-series.yml@refs/heads/main`;
  const target = environmentSchema.safeParse(env.TARGET_ENV);
  if (!series || !/^\d+$/.test(env.GITHUB_RUN_ID ?? '') || !target.success || !env.MODEL || !getProduct(env.MODEL)) {
    throw new Error('Series copy requires the serialized forecast-series workflow on main');
  }
}

export function assertAuthority(authority: PublicationAuthority, model: ModelId): void {
  if (!authority || authority[issued] !== true || authority.model !== model || authority.group !== `forecast-${authority.environment}-${model}`) throw new Error('Missing matching serialized publication authority');
}
