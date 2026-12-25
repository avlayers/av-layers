import { describe, expect, it, vi } from 'vitest';
import type { ApiClient, PinnedBuild } from '@av/client';
import { PRODUCTS } from '@av/contracts/models';
import type { CatalogModelEntry } from '@av/contracts/publication';
import type { LatLon } from '@av/pilot';
import { buildOf, CYCLE, firstHours, HOUR, NOW, PLACE } from '../../../test/served.ts';
import type { Choice } from '../../feed.ts';
import { blank, valueOf } from '../../reading.ts';
import { RequestCache } from '../requests.ts';
import { createRuns } from './index.ts';
import { isBehind, isNewer } from './newer.ts';

const SPACING: Readonly<Record<string, number>> = { hrdps: 2500, rrfs: 3000, 'icon-eu': 7000, gfs: 25_000 };
const rowOf = (build: PinnedBuild, more: Partial<CatalogModelEntry> = {}): CatalogModelEntry => {
  const { model, cycle, buildId } = build.manifest;
  const bounds: CatalogModelEntry['bounds'] = [-180, -90, 180, 90];
  const spacing = { nominalDxMeters: SPACING[model]! };
  return { ...{ model, cycle, latestBuildId: buildId, available: true, bounds, ...spacing }, ...more };
};
const buildAt = (model: string, hours = 0, id = `${model}-${100 + hours}`): PinnedBuild =>
  buildOf({ model, id, cycle: CYCLE + hours * HOUR, hours: firstHours(48) });

/** A server whose newest builds and list can change, and that leaves places out. */
function server(...builds: PinnedBuild[]) {
  const state = {
    builds,
    rows: builds.map(build => rowOf(build)),
    isOut: (_model: string, _place: LatLon): boolean => false,
    now: NOW
  };
  const api = {
    catalog: vi.fn(async () => state.rows),
    latest: vi.fn(async (model: string) => {
      const build = state.builds.find(({ manifest }) => manifest.model === model);
      if (!build) throw new Error('404');
      return build;
    }),
    isWithdrawn: () => false,
    sample: vi.fn(async ({ manifest }: PinnedBuild, { layers, ...place }: LatLon & { layers: readonly string[] }) => {
      const status = state.isOut(manifest.model, place) ? 'outside-domain' : 'valid';
      return { frames: [{ layers: Object.fromEntries(layers.map(id => [id, { status, value: null }])) }] };
    })
  };
  const requests = new RequestCache();
  const runs = createRuns(api as unknown as ApiClient, requests, () => state.now);
  const best = (place = PLACE, choice: Choice = { model: null }, isSure = false) =>
    valueOf(runs.chain(place, choice, isSure))?.map(({ build }) => build.manifest.buildId);
  /** The runs of a place once they stand like this. */
  const becomes = (ids: readonly string[] | undefined, ...how: Parameters<typeof best>): Promise<void> =>
    vi.waitFor(() => {
      expect(best(...how)).toEqual(ids);
    });
  return { state, api, runs, requests, best, becomes };
}

describe('the runs that speak for a place', () => {
  /* a turned rectangle that ends north of Denver, though its box reaches far beyond */
  const turned = PRODUCTS.find(({ modelId }) => modelId === 'hrdps')!;
  const hrdps = buildOf({ model: 'hrdps', id: 'fine', cycle: CYCLE, hours: firstHours(48), grid: turned.grid });
  const denver = { lat: 39.742, lon: -105.241 };
  const calgary = { lat: 51.05, lon: -114.07 };
  it('are those whose grid holds it', async () => {
    const { runs, state, becomes } = server(hrdps, buildAt('gfs'));
    state.rows = [rowOf(hrdps, { bounds: [...turned.bounds] }), rowOf(buildAt('gfs'))];
    await becomes(['fine'], calgary);
    await becomes(['gfs-100'], denver);
    expect(valueOf(runs.over(denver))?.map(({ model }) => model)).toEqual(['gfs']);
  });
  it('are not those that leave it out: asked for a map, and heard from any other answer', async () => {
    const { api, runs, state, best, becomes } = server(buildAt('icon-eu'), buildAt('gfs'));
    state.isOut = model => model === 'icon-eu';
    await becomes(['icon-eu-100']);
    expect(api.sample).not.toHaveBeenCalled();
    /* the map is drawn meanwhile: mostly the place is there */
    expect(best(PLACE, { model: null }, true)).toEqual(['icon-eu-100']);
    await becomes(['gfs-100'], PLACE, { model: null }, true);
    expect(best()).toEqual(['icon-eu-100']);

    runs.leaveOut(valueOf(runs.chain(PLACE, { model: null }))![0]!, PLACE);
    expect(best()).toEqual(['gfs-100']);
    expect(best({ lat: PLACE.lat, lon: PLACE.lon + 1 })).toEqual(['icon-eu-100']);
  });
  it('are none where nobody forecasts anything', async () => {
    const { runs, state } = server(buildAt('icon-eu'));
    state.rows = [rowOf(state.builds[0]!, { bounds: [0, 0, 1, 1] })];
    await vi.waitFor(() => {
      expect(runs.chain(PLACE, { model: null })).toEqual(blank('outside'));
    });
    expect(valueOf(runs.over(PLACE))).toEqual([]);
  });
  it('are the best ones where the chosen model is out of service or has nothing there', async () => {
    const chosen: Choice = { model: 'hrdps' };
    const { state, becomes } = server(hrdps, buildAt('gfs'));
    await becomes(['fine'], calgary, chosen);
    await becomes(['gfs-100'], denver, chosen);
    state.rows = [rowOf(hrdps, { available: false }), rowOf(buildAt('gfs'))];
    const closed = server(...state.builds);
    closed.state.rows = state.rows;
    await closed.becomes(['gfs-100'], calgary, chosen);
  });
});

describe('time goes by', () => {
  it('and a run that becomes late keeps its place until its successor is here', async () => {
    const { state, best, becomes, runs } = server(buildAt('icon-eu'), buildAt('gfs', 24));
    await becomes(['icon-eu-100', 'gfs-124']);
    state.now += 20 * HOUR;
    expect(best()?.[0]).toBe('icon-eu-100');
    expect(valueOf(runs.over(PLACE))![0]!.late).toBe(true);
    /* a new list puts it after the one that came in time */
    await runs.renew();
    expect(best()?.[0]).toBe('gfs-124');
  });
  it('and a newer run takes over, but never an older one: the phone may answer with what it kept', async () => {
    const { state, api, best, becomes, runs } = server(buildAt('gfs', 6));
    await becomes(['gfs-106']);
    state.builds = [buildAt('gfs')];
    state.rows = [rowOf(buildAt('gfs'))];
    await runs.renew();
    expect(best()).toEqual(['gfs-106']);
    /* the list was newer than the run that came for it */
    state.rows = [rowOf(buildAt('gfs', 12))];
    await runs.renew();
    expect([best(), api.latest.mock.calls.length]).toEqual([['gfs-106'], 2]);
    state.builds = [buildAt('gfs', 12)];
    await runs.renew();
    expect(best()).toEqual(['gfs-112']);
  });
  it('and a list that knows less than the last one is forgotten', async () => {
    const { state, best, becomes, runs } = server(buildAt('icon-eu'), buildAt('gfs'));
    await becomes(['icon-eu-100']);
    const { rows } = state;
    state.rows = [rowOf(buildAt('gfs'))];
    await runs.renew();
    expect(best()).toEqual(['icon-eu-100']);
    state.rows = [rowOf(buildAt('icon-eu'), { available: false }), rows[1]!];
    await runs.renew();
    expect(best()).toEqual(['gfs-100']);
  });
});

describe('newer', () => {
  const run = (hours: number, buildId: string, rolledBackFrom?: readonly string[]) => ({
    ...{ cycle: new Date(CYCLE + hours * HOUR).toISOString(), buildId },
    ...(rolledBackFrom ? { rolledBackFrom } : {})
  });
  it('is a later cycle, a later build of the same, or one that others were taken back for', () => {
    const held = run(6, 'b2');
    const others = [run(12, 'a'), run(6, 'b3'), run(0, 'b1', ['b2']), run(0, 'b9'), run(6, 'b1'), held, {}];
    expect(others.map(other => isNewer(other, held))).toEqual([true, true, true, false, false, false, false]);
  });
  it('a list that lacks a model, or has only an older run of it, is behind', () => {
    const list = [buildAt('icon-eu', 6), buildAt('gfs', 6)].map(build => rowOf(build));
    expect(isBehind(list, list)).toBe(false);
    expect(isBehind(list.slice(1), list)).toBe(true);
    expect(isBehind([rowOf(buildAt('icon-eu')), list[1]!], list)).toBe(true);
    expect(isBehind([rowOf(buildAt('icon-eu'), { rolledBackFrom: ['icon-eu-106'] }), list[1]!], list)).toBe(false);
    expect(isBehind([...list, rowOf(buildAt('rrfs'))], list)).toBe(false);
  });
});
