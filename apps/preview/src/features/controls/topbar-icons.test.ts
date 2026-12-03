import { describe, expect, it } from 'vitest';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import {
  cleanModelDisplayLabel,
  formatModelResolutionKm,
  modelApproxKm,
  modelChip,
  modelChoices,
  modelRegionSubtitle,
  WIND_ENCODING_OPTIONS
} from './topbar-model';
import { LAYER_IDS } from '@av/contracts/layers';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import { WEATHER_CHANNELS, fieldButton, formatWindLevelLabel } from '../../layers/channels';
import { layerRecord, scalarLayer } from '../../layers/registry';
import { resolveChannelStyles } from '../map/channel-styles';
import { MAP_THEMES, THEME_OPTIONS } from '../../themes/registry';

describe('topbar icon controls, model km resolution badges & composable per-channel style resolution', () => {
  it('defines compact unnumbered labels and chip names for all 8 soaring map styles', () => {
    expect(THEME_OPTIONS).toHaveLength(MAP_THEMES.length);
    for (const option of THEME_OPTIONS) {
      expect(option.label).not.toMatch(/^\d+\s*·/);
      expect(option.summary.length).toBeGreaterThan(0);
      expect(option.chipLabel.length).toBeGreaterThan(2);
      expect(option.chipLabel.length).toBeLessThanOrEqual(10);
    }
  });

  it('computes approximate horizontal resolution in km for every configured NWP model', () => {
    expect(modelApproxKm('gfs')).toBe(28);
    expect(formatModelResolutionKm('gfs')).toBe('28 km');
    expect(formatModelResolutionKm('icon-eu')).toBe('7 km');
    expect(formatModelResolutionKm('rrfs')).toBe('3 km');
    expect(formatModelResolutionKm('hrdps')).toBe('2.5 km');
    expect(formatModelResolutionKm('av-wrf')).toBe('3 km');
    expect(formatModelResolutionKm('wrf-va-1km')).toBe('1 km');
    expect(formatModelResolutionKm(null)).toBeNull();
    expect(cleanModelDisplayLabel('RRFS (CONUS)')).toBe('RRFS');
    expect(cleanModelDisplayLabel('WRF-NOVA 1 km (RRFS)')).toBe('WRF-NOVA');
    expect(cleanModelDisplayLabel('WRF-NOVA')).toBe('WRF-NOVA');
    for (const option of MODEL_OPTIONS) {
      expect(modelRegionSubtitle(option.modelId)?.length).toBeGreaterThan(3);
    }
  });

  it('normalizes lift, wind, clouds, rain, isobars, and peek in the unified channel dock', () => {
    expect(WEATHER_CHANNELS.map(c => c.key)).toEqual(['lift', 'convergenceLines', 'wind', 'clouds', 'rain', 'isobars']);
    expect(WEATHER_CHANNELS.filter(c => c.hasStyles).map(c => c.key)).toEqual(['wind']);
    expect(WIND_ENCODING_OPTIONS.map(opt => opt.id)).toEqual(['trails', 'barbs', 'hybrid']);
    expect(formatWindLevelLabel('surface', 'metric')).toBe('ground');
    expect(formatWindLevelLabel('lift', 'imperial')).toBe('TOL');
    expect(formatWindLevelLabel(1000, 'metric')).toBe('1,000 m AGL');
    expect(formatWindLevelLabel(1000, 'imperial')).toBe('3,300 ft AGL');
    for (const channel of WEATHER_CHANNELS) {
      for (const theme of MAP_THEMES) {
        expect(channel.detail(theme).length).toBeGreaterThan(0);
      }
    }
  });

  it('binds the cloud style to the theme', () => {
    expect(resolveChannelStyles('classic').cloudStyle).toBe('sunlit-veil');
    expect(resolveChannelStyles('stone').cloudStyle).toBe('sunlit-veil');
    expect(resolveChannelStyles('slate').cloudStyle).toBe('satellite-ir');
    expect(resolveChannelStyles('chart').cloudStyle).toBe('nephanalysis');
  });
});

it('gives Lift and every field layer a Field button glyph and hover copy', () => {
  for (const field of ['lift' as const, ...LAYER_IDS.filter(id => scalarLayer(id) && !layerRecord(id).hidden)]) {
    const record = fieldButton(field);
    expect(record?.glyph, field).toBeDefined();
    expect(record?.detail('classic').length, field).toBeGreaterThan(10);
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
