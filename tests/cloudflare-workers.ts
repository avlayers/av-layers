/** Node stand-in for the `cloudflare:workers` runtime module, enough for Worker entrypoints to load under Vitest. */
/** @public Resolved through the alias in vitest.config.ts. */
export class WorkerEntrypoint<Env = unknown> {
  constructor(readonly ctx: unknown, readonly env: Env) {}
}
