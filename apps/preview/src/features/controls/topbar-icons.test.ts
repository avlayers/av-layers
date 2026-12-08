import { describe, expect, it } from 'vitest';
import { AUTO_MODEL_ID } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import {
  formatModelResolutionKm,
  modelApproxKm,
  modelChip,
  modelChoices,
  modelInView,
  modelRegionSubtitle
} from './topbar-model';
import { LAYER_IDS } from '@av/contracts/layers';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import { fieldButton } from '../../layers/channels';
import { layerRecord, scalarLayer } from '../../layers/registry';

describe('topbar icon controls, model km resolution badges & composable per-channel style resolution', () => {
  it('computes approximate horizontal resolution in km for every configured NWP model', () => {
    expect(modelApproxKm('gfs')).toBe(28);
    expect(formatModelResolutionKm('gfs')).toBe('28 km');
    expect(formatModelResolutionKm('icon-eu')).toBe('7 km');
    expect(formatModelResolutionKm('rrfs')).toBe('3 km');
    expect(formatModelResolutionKm('hrdps')).toBe('2.5 km');
    expect(formatModelResolutionKm('av-wrf')).toBe('3 km');
    expect(formatModelResolutionKm('wrf-va-1km')).toBe('1 km');
    expect(formatModelResolutionKm(null)).toBeNull();
    for (const option of MODEL_OPTIONS) {
      expect(modelRegionSubtitle(option.modelId)?.length).toBeGreaterThan(3);
    }
  });

});

it('gives Lift and every field layer a Field button glyph and hover copy', () => {
  for (const field of ['lift' as const, ...LAYER_IDS.filter(id => scalarLayer(id) && !layerRecord(id).hidden)]) {
    const record = fieldButton(field);
    expect(record?.glyph, field).toBeDefined();
    if (field === 'lift') { expect(record.title).toBe('Dry top'); expect(record.detail(null)).toBe(''); }
    else expect(record.detail(null).length, field).toBeGreaterThan(10);
  }
});

it('names the model chip by the chosen model, Auto by the model it resolved to', () => {
  const build = fixtureBuild();
  expect(modelChip('auto', null, null)).toEqual({ name: 'Auto', km: null, emblem: 'auto', auto: true });
  expect(modelChip('auto', build, null)).toEqual({ name: 'Auto · GFS', km: formatModelResolutionKm('gfs'), emblem: 'gfs', auto: true });
  expect(modelChip('icon-eu', build, null)).toMatchObject({ name: 'ICON-EU', emblem: 'icon-eu', auto: false });
  expect(modelChip('auto', build, 'gfs')).toEqual({ name: 'Synthetic fixture', km: null, emblem: 'gfs', auto: false });
});

it('lists Auto first, badged with its resolved grid, then every model', () => {
  const choices = modelChoices(modelChip('auto', fixtureBuild(), null), null);
  expect(choices[0]).toMatchObject({ modelId: 'auto', km: formatModelResolutionKm('gfs'), auto: true });
  expect(modelChoices(modelChip('gfs', null, null), null)[0]!.km).toBe('Finest');
  expect(choices.slice(1).map(choice => choice.modelId)).toContain('icon-eu');
  expect(modelChoices(modelChip('auto', null, 'gfs'), 'gfs')).toEqual([{ modelId: 'gfs', label: 'Synthetic fixture', km: null }]);
});

it('keeps the view for a model that draws any of the camera', () => {
  const woodstock = [-74.3, 41.9, -73.9, 42.2] as const, atlantic = [-90, 10, 20, 65] as const;
  expect(modelInView('rrfs', woodstock)).toBe(true);
  expect(modelInView('icon-eu', woodstock)).toBe(false);
  expect(modelInView('icon-eu', atlantic)).toBe(true);
  // Global and Auto cover everywhere; ICON's region meets a view across the dateline.
  expect(modelInView('gfs', [10, 80, 20, 85])).toBe(true);
  expect(modelInView(AUTO_MODEL_ID as ModelId, woodstock)).toBe(true);
  expect(modelInView('icon', [175, -45, 190, -35])).toBe(true);
  // An open point the model covers keeps the view, wherever the camera went.
  expect(modelInView('rrfs', [0, 0, 1, 1], { lat: 42.04, lon: -74.12 })).toBe(true);
});
