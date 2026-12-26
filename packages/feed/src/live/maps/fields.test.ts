import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FieldMosaic } from '@av/client';
import { STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { CLOUD_CUMULUS, CLOUD_TIER_SHIFT, FIELD_ENCODINGS, PRECIP_STORM_SHIFT } from '@av/contracts/wind-data';
import type { Box } from '@av/pilot';
import { STAR_RATING_PARAMETERS } from '@av/soaring/parameters';
import { answerOf, evenLift, evenly, mapSourceWith } from '../../../test/mapsource.ts';
import type { FieldId } from '../../feed.ts';
import { blank, unserved, valueOf } from '../../reading.ts';
import { climbOf } from '../air.ts';
import { fieldAt, RECIPES } from './fields.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const BOX: Box = [195_000, 129_000, 196_000, 130_000];
type Map = Exclude<FieldId, 'ridge'>;
const read = async (id: Map, layers: Readonly<Record<string, FieldMosaic | Error>>, descriptors = {}) => {
  const { maps } = mapSourceWith({ layers, descriptors, lift: evenLift(2900, 1400) });
  const answer = await answerOf(() => fieldAt(maps, id, 0, BOX, { model: null }));
  return answer.state === 'ready' ? valueOf(answer)!.at(195_400, 129_400) : answer;
};

it('every field of the map is read from a layer with tiles', () => {
  const layers = Object.values(RECIPES).map(({ layer }) => layer);
  expect(layers.filter(layer => !FIELD_ENCODINGS[layer])).toEqual(['usable-lift-msl']);
});
/** Thermals of 2 m/s, and a condensation level at 2,100 m. */
const thermals = (tier: number) => ({
  'thermal-velocity': evenly(2),
  'surface-lcl-msl': evenly(2100, tier << CLOUD_TIER_SHIFT)
});
it('has a cloud base only where there are cumulus', async () => {
  const base = (tier: number) => read('base', thermals(tier));
  expect([await base(CLOUD_CUMULUS), await base(CLOUD_CUMULUS - 1)]).toEqual([2100, null]);
});
it('has lift up to the base of cumulus', async () => {
  const top = (tier: number) => read('top', thermals(tier));
  expect([await top(CLOUD_CUMULUS), await top(CLOUD_CUMULUS - 1)]).toEqual([2100, 2900]);
  expect(await read('climb', thermals(CLOUD_CUMULUS - 1))).toBeCloseTo(climbOf(2));
  const low = { ...thermals(CLOUD_CUMULUS), 'surface-lcl-msl': evenly(1650, CLOUD_CUMULUS << CLOUD_TIER_SHIFT) };
  expect(await read('climb', low)).toBeLessThan(climbOf(2) - 0.5);
});
it('fails without the cloud base, and does not show lift above it', async () => {
  const failed = { ...thermals(CLOUD_CUMULUS), 'surface-lcl-msl': new Error('503') };
  expect([await read('top', failed), await read('climb', failed)]).toEqual([blank('failed'), blank('failed')]);
});
it('has no stars where a hazard rules them out', async () => {
  const stars = evenly(3);
  expect(await read('stars', { 'star-rating': stars })).toBe(3);
  const ruledOut = { ...stars, flags: stars.flags.map(() => STATUS_NO_LIFT) };
  expect(await read('stars', { 'star-rating': ruledOut })).toBe(0);
});
it('has the same storm energy for every kind of parcel', async () => {
  const energy = { 'cape-jkg': evenly(800) };
  const parcel = (kind: string) => ({ 'cape-jkg': { definition: { kind: 'cape', parcel: kind } } });
  expect(await read('cape', energy, parcel('most-unstable'))).toBe(800);
  expect(await read('cape', energy, parcel('mixed-layer'))).toBe(800 * STAR_RATING_PARAMETERS.mixedLayerCapeFactor);
});
it('has cloud cover as a share, and storms from the tiles of the rain', async () => {
  expect(await read('cover', { 'cloud-cover-total': evenly(40) })).toBeCloseTo(0.4);
  expect(await read('storm', { 'precip-rate': evenly(0, 2 << PRECIP_STORM_SHIFT) })).toBe(2);
});
it('tells a place without a value from one without lift or cloud', async () => {
  const none = (own: FieldMosaic): FieldMosaic => ({ ...own, flags: own.flags.map(() => STATUS_UNAVAILABLE) });
  const lost = none(evenly(7));
  /* the cell of the place, in a layer that has values elsewhere */
  const holed = { ...lost, flags: lost.flags.map((flag, i) => (i ? flag : STATUS_VALID)) };
  expect(await read('gust', { 'wind-gust-10m': holed })).toBeUndefined();
  expect(await read('climb', { ...thermals(0), 'thermal-velocity': lost })).toBeUndefined();
  expect(await read('base', { 'surface-lcl-msl': holed })).toBeUndefined();
  expect(await read('gust', { 'wind-gust-10m': lost })).toEqual(unserved('layer'));
  const { maps } = mapSourceWith({ layers: thermals(0), lift: evenLift(1200, 0, STATUS_NO_LIFT) });
  const top = await answerOf(() => fieldAt(maps, 'top', 0, BOX, { model: null }));
  expect(valueOf(top)!.at(195_400, 129_400)).toBeNull();
});
it('tells how strong the mean motion of a cell can be on the grid of the model', async () => {
  const { maps } = mapSourceWith({ layers: { 'bl-w': evenly(0), 'wind-gust-10m': evenly(7) } });
  const strongest = async (id: Map) => {
    const field = await answerOf(() => fieldAt(maps, id, 0, BOX, { model: null }));
    return valueOf(field)!.strongest;
  };
  expect([await strongest('vertical'), await strongest('gust')]).toEqual([0.2, undefined]);
});
it('says which field the model does not have', async () => {
  expect(await read('gust', {})).toEqual(unserved('layer'));
  expect(await read('sight', {})).toEqual(unserved('sight'));
});
