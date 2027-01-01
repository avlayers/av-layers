import type { GeographicBounds } from '@av/contracts/geometry';
import type { projectClientManifest } from '@av/contracts/manifest-client';

/** What an optional sync of one held run reads and writes: files the pack can go without, each fetched and checked on its own. */
export interface OptionalSyncContext {
  /** `buildCache(buildId)`, where the run's files live. */
  readonly cache: Cache;
  /** The cache of the pack's static assets, which by then holds its site tiles. */
  readonly assets: () => Promise<Cache>;
  /** The app's own origin, which serves the site tiles. */
  readonly origin: string;
  readonly root: string;
  readonly manifest: ReturnType<typeof projectClientManifest>['manifest'];
  readonly bounds: GeographicBounds;
  /** The model's area; absent for a global model. */
  readonly modelBounds?: GeographicBounds;
  readonly ask: (url: string, signal: AbortSignal) => Promise<Response>;
}

/** Returns `true` once the files are stored or known absent, or `false` when a later online sync should try again. Throws only an abort. */
export type OptionalSync = (context: OptionalSyncContext, signal: AbortSignal) => Promise<boolean>;
