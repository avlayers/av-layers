/** A forecast API whose list of runs changes, for the tests of the runs in use. */
import { expect, onTestFinished, vi } from 'vitest';
import type { ApiClient, PinnedBuild } from '@av/client';
import type { CatalogModelEntry } from '@av/contracts/publication';
import type { LatLon } from '@av/pilot';
import type { Choice } from '../src/feed.ts';
import { RequestCache } from '../src/live/requests.ts';
import { createRuns } from '../src/live/runs/index.ts';
import { valueOf } from '../src/reading.ts';
import { buildOf, CYCLE, firstHours, HOUR, NOW, PLACE } from './served.ts';
import { until } from './until.ts';

const SPACING: Readonly<Record<string, number>> = { hrdps: 2500, rrfs: 3000, 'icon-eu': 7000, gfs: 25_000 };
export const rowOf = (build: PinnedBuild, more: Partial<CatalogModelEntry> = {}): CatalogModelEntry => {
  const { model, cycle, buildId, expiresAt } = build.manifest;
  const bounds: CatalogModelEntry['bounds'] = [-180, -90, 180, 90];
  const spacing = { nominalDxMeters: SPACING[model]! };
  return { ...{ model, cycle, latestBuildId: buildId, expiresAt, available: true, bounds, ...spacing }, ...more };
};
/** The entry of a model that the server could not read. */
export const unreadRow = ({ manifest: { model } }: PinnedBuild): CatalogModelEntry => ({
  ...{ model, available: false, error: 'storage-unavailable', bounds: [-180, -90, 180, 90] },
  nominalDxMeters: SPACING[model]!
});
export const buildAt = (model: string, hours = 0, id = `${model}-${100 + hours}`): PinnedBuild =>
  buildOf({ model, id, cycle: CYCLE + hours * HOUR, hours: firstHours(48) });

/** A server with a changing list of runs, and places without data. */
export function server(...builds: PinnedBuild[]) {
  const state = {
    builds,
    rows: builds.map(build => rowOf(build)),
    isOut: (_model: string, _place: LatLon): boolean => false,
    /** The list is from the storage of the phone. */
    isListStored: false,
    now: NOW
  };
  const api = {
    catalog: vi.fn(async () => state.rows),
    latest: vi.fn(async (model: string) => {
      const build = state.builds.find(({ manifest }) => manifest.model === model);
      if (!build) throw new Error('404');
      return build;
    }),
    isWithdrawn: vi.fn((_model: string, _id: string) => false),
    sample: vi.fn(async ({ manifest }: PinnedBuild, { layers, ...place }: LatLon & { layers: readonly string[] }) => {
      const status = state.isOut(manifest.model, place) ? 'outside-domain' : 'valid';
      return { frames: [{ layers: Object.fromEntries(layers.map(id => [id, { status, value: null }])) }] };
    })
  };
  const requests = new RequestCache();
  onTestFinished(() => requests.dispose());
  const storage = { setStored: vi.fn(), isListStored: () => state.isListStored };
  const runs = createRuns(api as unknown as ApiClient, requests, () => state.now, storage);
  const best = (place = PLACE, choice: Choice = { model: null }, isSure = false) =>
    valueOf(runs.chain(place, choice, isSure))?.map(({ build }) => build.manifest.buildId);
  /** The runs for a place once they have settled. */
  const becomes = (ids: readonly string[] | undefined, ...how: Parameters<typeof best>): Promise<void> =>
    until(() => {
      expect(best(...how)).toEqual(ids);
    });
  return { state, api, runs, requests, storage, best, becomes };
}
