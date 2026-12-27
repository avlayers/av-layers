import { describe, expect, it } from 'vitest';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { circularSpreadDeg, CORE_MODELS, isFineModel, modelCore } from './model-cores.ts';

describe('modelCore', () => {
  it('gives every configured model a core', () => {
    expect(MODEL_OPTIONS.map(option => option.modelId).filter(model => !CORE_MODELS.includes(model) || !modelCore(model))).toEqual([]);
  });

  it('puts a nested run with its forcing model, the manifest first', () => {
    expect(modelCore('wrf-va-1km')).toBe('fv3');
    expect(modelCore('wrf-nz-alps-1p5km')).toBe('icon');
    expect(modelCore('av-wrf', 'gfs')).toBe('fv3');
    expect(modelCore('icon-ch1')).toBe(modelCore('icon-eu'));
    expect(modelCore('hrdps')).toBe('gem');
  });

  it('marks only kilometre-scale grids fine', () => {
    expect(['icon-ch1', 'icon-ch2', 'rrfs', 'hrdps'].every(isFineModel)).toBe(true);
    expect(['gfs', 'icon', 'icon-eu'].some(isFineModel)).toBe(false);
  });
});

describe('circularSpreadDeg', () => {
  it('spans across north', () => {
    expect(circularSpreadDeg([350, 20])).toBe(30);
    expect(circularSpreadDeg([90])).toBeNull();
  });
});
