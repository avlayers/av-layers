// Workflow variables, one schema each. Workflows pass '' for an absent input and 'true'/'false' for booleans.

import * as z from 'zod';
import { MAX_FORECAST_SHARDS } from '@av/contracts/format';
import { environmentSchema, getProduct } from '@av/contracts/models';

const absent = (value: unknown) => value === '' ? undefined : value;
export const BUILD_ID_PATTERN = /^\d{8}T\d{6}Z-[a-f0-9-]{36}$/;
const required = z.preprocess(absent, z.string());
const optional = (schema: z.ZodString) => z.preprocess(absent, schema.optional());
const flag = z.preprocess(absent, z.enum(['true', 'false']).optional()).transform(value => value === 'true');
const runNumber = z.string().regex(/^[1-9]\d*$/, 'Must be a positive integer');

const fields = {
  TARGET_ENV: environmentSchema,
  MODEL: required.refine(model => getProduct(model) !== undefined, 'Unknown forecast model'),
  CLOUDFLARE_ACCOUNT_ID: z.string().regex(/^[0-9a-f]{32}$/i, 'Must be a 32 character hex account ID'),
  CLOUDFLARE_API_TOKEN: required,
  PAGES_PROJECT_NAME: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,56}[a-z0-9])?$/, 'Must be a lowercase project slug'),
  API_BASE_URL: required.pipe(z.url({ protocol: /^https$/ })).transform(value => new URL(value)).refine(
    url => !url.username && !url.password && !url.search && !url.hash && url.pathname === '/', 'Must be a root HTTPS URL without credentials, query or fragment'),
  R2_ACCESS_KEY_ID: required,
  R2_SECRET_ACCESS_KEY: required,
  FORECAST_SHARD_CREDENTIAL_KEY: z.string().regex(/^[a-f0-9]{64}$/i, 'Must be 32 bytes encoded as hex'),
  SHARD_ID: z.string().regex(/^(0|[1-9]\d*)$/).transform(Number).refine(id => id < MAX_FORECAST_SHARDS, `Must identify one of at most ${MAX_FORECAST_SHARDS} forecast shards`),
  CYCLE: optional(z.string()),
  ALLOW_SAME_CYCLE: flag,
  REPAIR: flag,
  RESUME_RUN_ID: optional(z.string().regex(/^[1-9]\d{0,19}$/, 'resume-run-id must be numeric')),
  RETAIN_FULL_ARTIFACTS: flag,
  AV_NUMERIC_WIND: flag,
  TERRAIN_CATALOG_REF: required,
  ACTION: z.enum(['rollback', 'cleanup', 'report']),
  BUILD_ID: optional(z.string().regex(BUILD_ID_PATTERN, 'Invalid rollback build ID')),
  SERIES_BUILD_ID: optional(z.string().regex(BUILD_ID_PATTERN, 'Invalid series build ID')),
  GITHUB_SHA: z.string().regex(/^[a-f0-9]{40}$/, 'Must be a commit SHA'),
  GITHUB_RUN_ID: runNumber,
  GITHUB_RUN_ATTEMPT: runNumber
};
type WorkflowEnv = z.output<z.ZodObject<typeof fields>>;
type WorkflowVariable = keyof WorkflowEnv;

const publisher = ['TARGET_ENV', 'MODEL', 'CLOUDFLARE_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'] as const;
const run = ['GITHUB_SHA', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT'] as const;
/** The variables each `pnpm operations` command reads. */
export const OPERATION_ENV = {
  deploy: ['TARGET_ENV', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'PAGES_PROJECT_NAME', 'API_BASE_URL', 'REPAIR', ...run],
  'forecast-terrain': [...publisher, 'TERRAIN_CATALOG_REF'],
  'forecast-plan': [...publisher, 'TERRAIN_CATALOG_REF', 'CLOUDFLARE_API_TOKEN', 'API_BASE_URL', 'FORECAST_SHARD_CREDENTIAL_KEY', 'CYCLE', 'ALLOW_SAME_CYCLE', 'AV_NUMERIC_WIND'],
  'forecast-shard': ['TARGET_ENV', 'MODEL', 'CLOUDFLARE_ACCOUNT_ID', 'FORECAST_SHARD_CREDENTIAL_KEY', 'SHARD_ID', 'RETAIN_FULL_ARTIFACTS'],
  'forecast-xc': [...publisher],
  forecast: [...publisher, 'API_BASE_URL', 'RESUME_RUN_ID', 'ALLOW_SAME_CYCLE', ...run],
  'forecast-series': [...publisher, 'SERIES_BUILD_ID'],
  'launch-file': [...publisher, 'SERIES_BUILD_ID'],
  'xc-file': [...publisher, 'SERIES_BUILD_ID'],
  maintenance: [...publisher, 'ACTION', 'BUILD_ID']
} as const satisfies Record<string, readonly WorkflowVariable[]>;
export type Operation = keyof typeof OPERATION_ENV;

/** Parse `names` from `env`, reporting every missing or invalid variable at once, one line each. */
export function parseWorkflowEnv<K extends WorkflowVariable>(names: readonly K[], env: NodeJS.ProcessEnv = process.env): Pick<WorkflowEnv, K> {
  const result = z.object(Object.fromEntries(names.map(name => [name, fields[name]]))).safeParse(env);
  if (result.success) return result.data as unknown as Pick<WorkflowEnv, K>;
  const lines = new Map<string, string>();
  for (const { path: [name], message } of result.error.issues) {
    if (!lines.has(String(name))) lines.set(String(name), `${String(name)}: ${absent(env[String(name)]) === undefined ? 'missing' : message}`);
  }
  throw new Error([...lines.values()].join('\n'));
}
