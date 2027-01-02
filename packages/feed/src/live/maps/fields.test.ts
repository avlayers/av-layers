import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FieldMosaic } from '@av/client';
import { STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import {
  CLOUD_CUMULUS,
  CLOUD_TIER_SHIFT,
  FIELD_ENCODINGS,
  PRECIP_STORM_SHIFT,
  STAR_HAZARD_SHIFT
} from '@av/contracts/wind-data';
import type { Box } from '@av/pilot';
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
const PLACES: { box: Box; step: number } = { box: [195_000, 129_000, 196_000, 130_000], step: 0 };
type Map = Exclude<FieldId, 'ridge'>;
const read = async (id: Map, layers: Readonly<Record<string, FieldMosaic | Error>>, descriptors = {}) => {
  const { maps } = mapSourceWith({ layers, descriptors, lift: evenLift(2900, 1400) });
  const answer = await answerOf(() => fieldAt(maps, id, 0, PLACES, { model: null }));
  return answer.state === 'ready' ? valueOf(answer)!.at(195_400, 129_400) : answer;
};

it('every field of the map is read from a layer with tiles, or worked out from the lift', () => {
  const layers = Object.values(RECIPES).map(({ layer }) => layer);
  expect(layers.filter(layer => !FIELD_ENCODINGS[layer])).toEqual(['usable-lift-msl', 'usable-lift-agl']);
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
  /* above the ground at 1,500 m */
  expect(await read('rise', thermals(CLOUD_CUMULUS))).toBe(600);
  expect(await read('climb', thermals(CLOUD_CUMULUS - 1))).toBeCloseTo(climbOf(2));
  const low = { ...thermals(CLOUD_CUMULUS), 'surface-lcl-msl': evenly(1650, CLOUD_CUMULUS << CLOUD_TIER_SHIFT) };
  expect(await read('climb', low)).toBeLessThan(climbOf(2) - 0.5);
});
it('shows both heights when the climb field is unavailable', async () => {
  const failed = { ...thermals(CLOUD_CUMULUS), 'thermal-velocity': new Error('503') };
  expect([await read('top', failed), await read('rise', failed), await read('climb', failed)]).toEqual([
    2100,
    600,
    blank('failed')
  ]);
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
  /* a third of a cell in a wide view */
  expect(await read('stars', { 'star-rating': evenly(3, 5 << STAR_HAZARD_SHIFT) })).toBeCloseTo(2);
});
it('has the energy for storms that the server has', async () => {
  const parcel = { 'cape-jkg': { definition: { kind: 'cape', parcel: 'mixed-layer' } } };
  expect(await read('cape', { 'cape-jkg': evenly(800) }, parcel)).toBe(800);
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
  const top = await answerOf(() => fieldAt(maps, 'top', 0, PLACES, { model: null }));
  expect(valueOf(top)!.at(195_400, 129_400)).toBeNull();
});
it('tells how strong the mean motion of a cell can be on the grid of the model', async () => {
  const { maps } = mapSourceWith({ layers: { 'bl-w': evenly(0), 'wind-gust-10m': evenly(7) } });
  const strongest = async (id: Map) => {
    const field = await answerOf(() => fieldAt(maps, id, 0, PLACES, { model: null }));
    return valueOf(field)!.strongest;
  };
  expect([await strongest('vertical'), await strongest('gust')]).toEqual([0.2, undefined]);
});
it('is not served by a model without its layer', async () => {
  expect(await read('gust', {})).toEqual(unserved('layer'));
});
