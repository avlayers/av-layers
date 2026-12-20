import { expect, it } from 'vitest';
import { WIND_HEIGHTS, WIND_MSL_HEIGHTS } from '@av/contracts/wind-data';
import { compactWindHeight, isMslStopBelowGround, lowestAboveGroundMslStop, parseWindPreferences, serializeWindPreferences, windLabelledTicks, windStopLabel, windStopsFor, windStopValue } from './wind-model';

it('converts each sampled height to feet within its rounding step', () => {
  for (const metres of new Set([...WIND_HEIGHTS, ...WIND_MSL_HEIGHTS])) {
    const feet = metres / 0.3048;
    expect(Math.abs(windStopValue(metres, 'imperial') - feet)).toBeLessThanOrEqual(feet < 1000 ? 5 : 50);
  }
  expect(windStopValue(1500, 'metric')).toBe(1500);
});

it('labels the ladder ends and the stops between in a few characters', () => {
  const labels = (reference: 'agl' | 'msl', units: 'metric' | 'imperial') => windLabelledTicks(reference).map(index => compactWindHeight(windStopsFor(reference)[index]!, units));
  expect(windStopsFor('agl')).toHaveLength(10);
  expect(windStopsFor('msl')).toHaveLength(12);
  expect(labels('agl', 'metric')).toEqual(['20', '250', '1k', '4k']);
  expect(labels('msl', 'metric')).toEqual(['100', '1k', '3k', '5.5k']);
  expect(labels('agl', 'imperial')).toEqual(['70', '820', '3.3k', '13.1k']);
  expect([compactWindHeight('surface', 'metric'), compactWindHeight('lift', 'imperial')]).toEqual(['SFC', 'TOL']);
  expect([windStopLabel(2500, 'metric'), windStopLabel(5500, 'imperial')]).toEqual(['2,500', '18,000']);
});

it('restores a stored height in the reference it was chosen in, and each reference keeps its own', () => {
  // A saved MSL height read under AGL comes back as the AGL height last chosen, never as 4,500 m above ground.
  const savedMsl = JSON.stringify({ style: 'trails', visible: true, height: 4500, fixedHeight: 250, fixedMslHeight: 4500, reference: 'msl' });
  expect(parseWindPreferences(savedMsl, 'agl')).toMatchObject({ height: 250, fixedHeight: 250, fixedMslHeight: 4500 });
  expect(parseWindPreferences(savedMsl, 'msl')).toMatchObject({ height: 4500, fixedHeight: 250, fixedMslHeight: 4500 });
  const savedAgl = JSON.stringify({ style: 'trails', visible: true, height: 20, fixedHeight: 20, fixedMslHeight: 2500, reference: 'agl' });
  expect(parseWindPreferences(savedAgl, 'msl')).toMatchObject({ height: 2500, fixedHeight: 20, fixedMslHeight: 2500 });
  expect(parseWindPreferences(JSON.stringify({ style: 'trails', visible: true, height: 20, fixedHeight: 20, reference: 'agl' }), 'msl')?.height).toBeUndefined();
});

it('round-trips what it stores, and reads broken or foreign storage as nothing or as safe parts', () => {
  const stored = serializeWindPreferences({ style: 'hybrid', visible: false, paused: false, height: 4000 }, 4000);
  expect(parseWindPreferences(stored)).toMatchObject({ style: 'hybrid', visible: false, height: 4000, fixedHeight: 4000 });
  expect(JSON.parse(stored)).not.toHaveProperty('fixedMslHeight');
  expect(parseWindPreferences('{not json')).toBeNull();
  expect(parseWindPreferences(null)).toBeNull();
  expect(parseWindPreferences(JSON.stringify({ style: 'spirals', visible: 'yes', height: 'orbit' }))).toMatchObject({ style: undefined, visible: undefined, height: undefined });
});

it('identifies underground MSL stops and the lowest above-ground stop for terrain heights', () => {
  const below = (groundM: number | null | undefined) => WIND_MSL_HEIGHTS.filter(stop => isMslStopBelowGround(stop, groundM));
  expect(below(0)).toEqual([]);
  expect(lowestAboveGroundMslStop(0)).toBe(100);
  expect(below(1480)).toEqual([100, 250, 500, 750, 1000]);
  expect(lowestAboveGroundMslStop(1480)).toBe(1500);
  expect(below(1500)).toEqual([100, 250, 500, 750, 1000, 1500]);
  expect(lowestAboveGroundMslStop(1500)).toBe(2000);
  expect(below(2400)).toEqual([100, 250, 500, 750, 1000, 1500, 2000]);
  expect(lowestAboveGroundMslStop(2400)).toBe(2500);
  expect(below(5600)).toEqual([...WIND_MSL_HEIGHTS]);
  expect(lowestAboveGroundMslStop(5600)).toBeUndefined();
  for (const missing of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    expect(below(missing)).toEqual([]);
    expect(lowestAboveGroundMslStop(missing)).toBe(100);
  }
});
