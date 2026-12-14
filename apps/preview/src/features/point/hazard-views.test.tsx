import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'preact-render-to-string';
import { assessHour, pointCardValues, pointHourStars, routePackReads, routePackValues, uncheckedText, type FrameSample, type FrameSampleLayer, type PinnedBuild } from '@av/client';
import { LAYERS, sampleStatusName, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID, type LayerId } from '@av/contracts/layers';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { publishedReduction, sampleCells } from '@av/contracts/sample-reduction';
import { decodeRoutePack, encodeRoutePack, ROUTE_PACK_NULL, routePackScale, routePackSurface } from '@av/contracts/route-pack';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import { HAZARD_CASES, reasonCode, type HazardCase } from '../../../../../tests/hour-fixture';
import { SiteHazards } from '../sites/site-hazards';
import { StarHazards } from './star-hazards';
import { Verdict } from './point-card';
import { createPointForecast } from '../../../../../packages/windgram/src/from-av-profile';
import { renderMeteogram } from '../../../../../packages/windgram/src/meteogram';

// TEST-01 part 1: each case goes through the sample reduction, a route pack, the launch's layer set and the Windgram's and
// Meteogram's own readers, and every view projects the same `assessHour` record (named footprint exceptions in
// `HAZARD_CASES`). A second pass runs the launch and the Meteogram on a build without the storm level.
const LAYER_IDS: LayerId[] = ['usable-lift-msl', 'usable-lift-agl', 'star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'cape-jkg', 'storm-level'];
const build = fixtureBuild({ layers: LAYER_IDS }), capeBuild = fixtureBuild({ layers: LAYER_IDS.filter(layer => layer !== 'storm-level') });
const { id: frameId, validTime } = build.manifest.frames[0]!;
afterEach(() => vi.useRealTimers());

/** The case's stored value and status per layer: a star hazard is the no-lift status; null is unavailable. */
function stored(c: HazardCase): Partial<Record<LayerId, { value: number; flags: number }>> {
  const value = (v: number | null) => v === null ? { value: NaN, flags: STATUS_UNAVAILABLE } : { value: v, flags: STATUS_VALID };
  return {
    'star-rating': c.stars === 'hazard' ? { value: 0, flags: STATUS_NO_LIFT } : value(c.stars === 'unavailable' ? null : c.stars),
    'star-rating-reason': value(typeof c.factor === 'number' ? c.factor : reasonCode(c.factor, c.flags)),
    ...Object.fromEntries(Object.entries(c.raw).map(([layer, v]) => [layer, value(v)]))
  };
}

/**
 * `/samples` at the point: four cells, the case at the nearest; the others hold a 4½ star climb hour with a lightning
 * level, so a categorical layer read anywhere but its nearest cell shows.
 */
function sampled(c: HazardCase, from: PinnedBuild = build): FrameSample {
  const decoy: Partial<Record<LayerId, number>> = { 'star-rating': 4.5, 'star-rating-reason': 3, 'storm-level': 3 };
  const contributors = [0.4, 0.2, 0.2, 0.2].map((weight, i) => ({ index: i, row: i >> 1, column: i & 1, weight }));
  const layers = Object.fromEntries(Object.entries(stored(c)).filter(([id]) => from.manifest.layers.includes(id as LayerId)).map(([id, cell]) => {
    const layer = id as LayerId, other = decoy[layer] === undefined ? cell : { value: decoy[layer], flags: STATUS_VALID };
    const sample = sampleCells({ contributors }, [cell, other, other, other], publishedReduction(layer, LAYERS[layer]));
    return [layer, { ...sample, status: sampleStatusName(sample.status, layer), surfaceId: 'gfs-native' } as FrameSampleLayer];
  }));
  return { ...build.manifest.frames[0]!, layers };
}

/** The route's hazard from an encoded and decoded v2 pack: route layers on the fine grid, the star layers on the native donor. */
function routed(c: HazardCase): string | null | undefined {
  const point = prepareGridGeometry(routePackSurface(build.manifest.surfaces)!.grid).gridToGeographic(0, 0)!;
  const { reads, packs } = routePackReads(build, [{ ...point, frame: frameId }]), cells = stored(c);
  const native = (['star-rating', 'star-rating-reason'] as const).map(layer => cells[layer]!), scales = native.map(cell => routePackScale([cell.value]));
  const pack = decodeRoutePack(encodeRoutePack({
    version: 2, buildId: build.manifest.buildId, block: [0, 0], columns: 1, rows: 1, frames: [frameId],
    layers: ['usable-lift-msl', 'precip-rate'], scales: [1, 100], values: new Int16Array([2000, c.raw['precip-rate'] === null ? ROUTE_PACK_NULL : c.raw['precip-rate'] * 100]), flags: Uint8Array.of(STATUS_VALID, c.raw['precip-rate'] === null ? STATUS_UNAVAILABLE : STATUS_VALID),
    native: { cells: [reads[0]!.nativeCell!], layers: ['star-rating', 'star-rating-reason'], scales,
      values: new Int16Array(native.map((cell, i) => Number.isNaN(cell.value) ? ROUTE_PACK_NULL : Math.round(cell.value * scales[i]!))), flags: new Uint8Array(native.map(cell => cell.flags)) }
  }));
  return routePackValues(build, reads[0]!, new Map([[packs[0]!.key, pack]]))?.hazard;
}

/** The launch mark from a `/samples` answer holding only the layers the launch asks for. */
async function launched(frame: FrameSample, from: PinnedBuild = build): Promise<string> {
  vi.useFakeTimers();
  const samples = vi.fn(async (_build: unknown, { layers }: { layers: readonly string[] }) => ({ points: [{ index: 0, sample: { frames: [
    { ...frame, layers: Object.fromEntries(layers.flatMap(layer => frame.layers[layer] ? [[layer, frame.layers[layer]]] : [])) }
  ] } }] }));
  const hazards = new SiteHazards({ samples } as never, () => undefined), site = { lat: 40, lon: -105 };
  hazards.update(from, frameId, [site]);
  await vi.advanceTimersByTimeAsync(600);
  expect(samples.mock.calls[0]![1].layers).toEqual(['star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', from === build ? 'storm-level' : 'cape-jkg']);
  hazards.cancel();
  return hazards.mark(site);
}

/** The map readout's glyphs for a hatched cell, from a `/samples` answer holding only the layers `StarHazards` asks for. */
async function readout(frame: FrameSample): Promise<readonly string[] | null> {
  vi.useFakeTimers();
  const samples = vi.fn(async (_build: unknown, { layers }: { layers: readonly string[] }) => ({ points: [{ index: 0, sample: { frames: [
    { ...frame, layers: Object.fromEntries(layers.flatMap(layer => frame.layers[layer] ? [[layer, frame.layers[layer]]] : [])) }
  ] } }] }));
  const hazards = new StarHazards({ samples } as never, () => undefined, new AbortController().signal);
  const reading = { build, frame: frameId, hazardCell: { key: 'cell', lat: 40, lon: -105 } } as never;
  hazards.glyphs(reading);
  await vi.advanceTimersByTimeAsync(200);
  expect(samples.mock.calls[0]![1].layers).toEqual(['star-rating', 'star-rating-reason', 'storm-level']);
  return hazards.glyphs(reading);
}

/**
 * The Windgram's and Sounding's bolt (the chart hour's storm level, as `createPointForecast` builds it) and whether the
 * Meteogram draws the hour's storm symbol, from the frame as the point session loads it.
 */
function charted(frame: FrameSample, from: PinnedBuild): { windgram: number | null; meteogram: boolean; meteogramUnchecked: boolean } {
  const forecast = createPointForecast(from, { lat: 40, lon: -105 }, { timeZone: 'UTC' })([{ id: frameId, validTime }], new Map([[frameId, frame]]));
  const { svg } = renderMeteogram({
    hours: forecast.hours, axis: [validTime], days: [{ key: validTime.slice(0, 10), daylight: null }], timeZone: 'UTC',
    width: 600, height: 320, system: 'metric', theme: 'paper', southernHemisphere: false, frame: () => frame, build: from, idPrefix: 'h'
  });
  return { windgram: forecast.hours[0]!.stormLevel ?? null, meteogram: /data-sky="storm"/.test(svg), meteogramUnchecked: /wg-mg-unchecked/.test(svg) };
}

describe('one hour, every view', () => {
  it.each(HAZARD_CASES.map(c => [c.name, c] as const))('%s', async (_name, c) => {
    const frame = sampled(c), hour = assessHour(frame, build), card = pointCardValues(frame, build).stars!;
    const verdict = renderToString(<Verdict stars={card} />), words = /class="point-hazard"[^>]*aria-label="([^"]*)"/.exec(verdict)?.[1] ?? '';
    const { meteogramUnchecked, ...charts } = charted(frame, build), unchecked = uncheckedText(hour);
    expect({
      card: words, strip: pointHourStars(frame), launch: await launched(frame), route: routed(c),
      readout: c.stars === 'hazard' ? await readout(frame) : null, ...charts
    }).toEqual(c.views);
    // The same checks on the card's `unchecked` glyph and the Meteogram's `?`.
    expect([unchecked, /class="point-stars" role="img" aria-label="([^"]*)" title="[^"]*"><svg/.exec(verdict)?.[1] ?? null, meteogramUnchecked])
      .toEqual([c.unchecked ?? null, c.unchecked ?? null, !!c.unchecked]);
  });

  it.each(HAZARD_CASES.map(c => [c.name, c] as const))('%s, on a build without the storm level', async (_name, c) => {
    const frame = sampled(c, capeBuild);
    expect(frame.layers['storm-level']).toBeUndefined();
    const { windgram, meteogram } = charted(frame, capeBuild);
    expect({ launch: await launched(frame, capeBuild), meteogram, windgram }).toEqual({ ...c.cape, windgram: null });
  });

  it('keeps the missing checks on the record', () => {
    const missing = (name: string) => assessHour(sampled(HAZARD_CASES.find(c => c.name === name)!), build).missing;
    expect(['missing CAPE below the 3-star cap', 'missing CAPE at the 3-star cap', 'missing CAPE above the 3-star cap'].map(missing)).toEqual([['cape'], ['cape'], ['cape']]);
    expect(missing('unavailable storm level')).toEqual(['storm']);
    expect(missing('ring hour')).toEqual([]);
  });
});
