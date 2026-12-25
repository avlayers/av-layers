import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FieldMosaic } from '@av/client';
import { STATUS_NO_LIFT } from '@av/contracts/layers';
import { CLOUD_CUMULUS, CLOUD_TIER_SHIFT, FIELD_ENCODINGS, PRECIP_STORM_SHIFT } from '@av/contracts/wind-data';
import type { Box } from '@av/pilot';
import { STAR_RATING_PARAMETERS } from '@av/soaring/parameters';
import { answerOf, evenly, mapSourceWith } from '../../../test/mapsource.ts';
import type { FieldId } from '../../feed.ts';
import { unserved, valueOf } from '../../reading.ts';
import { fieldAt, RECIPES } from './fields.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const BOX: Box = [195_000, 129_000, 196_000, 130_000];
type Map = Exclude<FieldId, 'ridge'>;
const read = async (id: Map, layers: Readonly<Record<string, FieldMosaic>>, descriptors = {}) => {
  const { maps } = mapSourceWith({ layers, descriptors });
  const answer = await answerOf(() => fieldAt(maps, id, 0, BOX, { model: null }));
  return answer.state === 'ready' ? valueOf(answer)!.at(195_400, 129_400) : answer;
};

it('every field of the map is read from a layer with tiles', () => {
  const layers = Object.values(RECIPES).map(({ layer }) => layer);
  expect(layers.filter(layer => !FIELD_ENCODINGS[layer])).toEqual([]);
});
it('has a cloud base only where there are cumulus', async () => {
  const base = (tier: number) => ({ 'surface-lcl-msl': evenly(2100, tier << CLOUD_TIER_SHIFT) });
  expect([await read('base', base(CLOUD_CUMULUS)), await read('base', base(CLOUD_CUMULUS - 1))]).toEqual([2100, null]);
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
it('says which field the model does not have', async () => {
  expect(await read('gust', {})).toEqual(unserved('layer'));
  expect(await read('sight', {})).toEqual(unserved('sight'));
});
