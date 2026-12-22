import { INDEXED_PRODUCT, SPLIT_PRODUCT } from '~tests/model-fixtures.js';
import { describe, expect, it } from 'vitest';
import { getProduct } from './products.js';
import { LIFT_METHOD, LIFT_METHOD_PARAMETERS, METHODS, MODEL_LEVEL_LIFT_METHOD, PRECIPITATION_ALL_HOURS_METHOD, TERRAIN_CLEARANCE_METHOD, TERRAIN_COLUMN_PARAMETERS, TERRAIN_COLUMN_METHODS_BY_VERTICAL_COORDINATE, terrainColumnMethodForProduct, createProductDescriptors, createWholeDomainDescriptors, descriptorSchema, nativeMethodForLayer, NATIVE_METHODS_BY_VERTICAL_COORDINATE, NATIVE_METHOD_PARAMETERS, NORMALIZED_INPUTS, methodDescriptorSchema } from './index.js';
import { deriveSoaringViews, NATIVE_DIAGNOSTIC_PARAMETERS } from '@av/soaring';

describe('implemented method snapshots', () => {
  it('projects source-declared interval gust maxima without changing instantaneous source snapshots', () => {
    const product = { ...INDEXED_PRODUCT, layers: [...INDEXED_PRODUCT.layers, 'wind-gust-10m' as const],
      upstream: { ...INDEXED_PRODUCT.upstream, auxSurface: { gust10mMps: { statistic: 2 } } } };
    const maximum = createProductDescriptors(product), gust = maximum.layers['wind-gust-10m']!;
    const instantProduct = { ...product, upstream: { ...product.upstream, auxSurface: {} } }, instant = createProductDescriptors(instantProduct);
    expect([gust.timeSupport, maximum.methods[gust.methodId]!.inputs.gust10mMps!.timeSupport, instant.layers['wind-gust-10m']!.timeSupport,
      instant.methods[gust.methodId]!.inputs.gust10mMps!.timeSupport, NORMALIZED_INPUTS.gust10mMps.timeSupport])
      .toEqual(['interval-maximum', 'interval-maximum', 'valid-time', 'valid-time', 'valid-time']);
    expect(NORMALIZED_INPUTS.lightningThreat).toMatchObject({ units: '1', timeSupport: 'interval-maximum' });
  });

  it.each([INDEXED_PRODUCT, SPLIT_PRODUCT])('publishes $modelId whole-domain layers with their actual methods and ground references', product => {
    const descriptors = createWholeDomainDescriptors(product), legacy = createProductDescriptors(product);
    const method = TERRAIN_COLUMN_METHODS_BY_VERTICAL_COORDINATE[product.capabilities.verticalCoordinate];
    expect(descriptors.layers['usable-lift-msl']).toMatchObject({ methodId: method.id, verticalReference: 'MSL' });
    expect(descriptors.layers['usable-lift-agl']).toMatchObject({ methodId: method.id, verticalReference: 'terrain-AGL', label: 'Usable lift depth (terrain AGL)' });
    expect(descriptors.methods[method.id]).toEqual(method);
    expect(Object.keys(descriptors.methods)).toEqual(product.layers.includes('precip-rate') ? [method.id, PRECIPITATION_ALL_HOURS_METHOD.id] : [method.id]);
    if (product.layers.includes('precip-rate')) expect(descriptors.layers['precip-rate']).toEqual(legacy.layers['precip-rate']);
    expect(legacy.layers['usable-lift-agl'].verticalReference).toBe('model-AGL');
    expect(descriptorSchema.parse(descriptors)).toEqual(descriptors);
  });

  it.each([INDEXED_PRODUCT, SPLIT_PRODUCT])('describes $modelId terrain-column refinement separately from its native atmospheric method and legacy clearance', product => {
    const base = createProductDescriptors(product), whole = createWholeDomainDescriptors(product);
    const method = TERRAIN_COLUMN_METHODS_BY_VERTICAL_COORDINATE[product.capabilities.verticalCoordinate];
    const native = base.methods[base.layers['usable-lift-msl'].methodId];
    const pressureInput = product.capabilities.verticalCoordinate === 'model-levels' ? 'pressurePa' : 'pressureLevelsHpa';
    const otherPressureInput = pressureInput === 'pressurePa' ? 'pressureLevelsHpa' : 'pressurePa';
    expect(whole.layers['usable-lift-msl']).toMatchObject({ methodId: method.id, verticalReference: 'MSL' });
    expect(whole.layers['usable-lift-agl']).toMatchObject({ methodId: method.id, verticalReference: 'terrain-AGL' });
    expect(whole.methods[method.id]).toEqual(method);
    expect(method.spatialSupport).toBe('bilinear-neighborhood');
    expect(method.outputs).toEqual(['usable-lift-msl', 'usable-lift-agl']);
    expect(base.layers['usable-lift-agl'].verticalReference).toBe('model-AGL');
    expect(native.id).not.toBe(method.id);
    expect(method.id).not.toBe(TERRAIN_CLEARANCE_METHOD.id);
    expect(method.requiredInputs).toEqual([...native.requiredInputs, ...TERRAIN_CLEARANCE_METHOD.requiredInputs, 'nativeCloudSupport']);
    expect(method.requiredInputs).toContain(pressureInput);
    expect(method.requiredInputs).not.toContain(otherPressureInput);
    expect(method.inputs[pressureInput]).toEqual(native.inputs[pressureInput]);
    expect(method.parameters).toBe(TERRAIN_COLUMN_PARAMETERS);
    expect(method.parameters.gribQuantizationRelativeHumidityLimit).toBe(native.parameters.gribQuantizationRelativeHumidityLimit);
    expect(TERRAIN_CLEARANCE_METHOD.requiredInputs).toEqual(['convectiveDepthTopMslM', 'buoyancyM2S3', 'branch', 'terrainElevationM']);
    expect(TERRAIN_CLEARANCE_METHOD.inputs.branch).toMatchObject({ id: 'branch', quantity: 'convective-physical-support-branch', units: 'code' });
    expect(TERRAIN_CLEARANCE_METHOD.caveats[0]).toContain('both MSL and AGL outputs');
    expect(TERRAIN_CLEARANCE_METHOD.caveats[1]).toContain('All positive-weight contributors must be convective');
  });
  it('shares one lift dependency/parameter snapshot across MSL and AGL', () => {
    const descriptors = createProductDescriptors(INDEXED_PRODUCT);
    expect(Object.keys(descriptors.methods)).toEqual(['dry-lenschow-1p2-v2', 'trailing-precipitation-rate-v2']);
    expect(descriptors.layers['usable-lift-msl'].methodId).toBe(descriptors.layers['usable-lift-agl'].methodId);
    const lift = descriptors.methods['dry-lenschow-1p2-v2']!;
    expect(lift.requiredInputs).toEqual(['terrainM', 'surfacePressurePa', 'temp2mK', 'specificHumidity2mKgKg', 'sensibleHeatFluxWm2', 'latentHeatFluxWm2', 'pressureLevelsHpa', 'hgtM', 'tempK']);
    expect(lift.parameters).toMatchObject({ sinkRateMps: 1.2, dryLapseRateKperM: 0.0098, gravityMps2: 9.80665, saturationRelativeTolerance: 1e-6, maximumProfileGapM: 1000, maximumBisectionIterations: 60 });
    expect(lift.inputs.sensibleHeatFluxWm2).toMatchObject({ quantity: 'upward-sensible-heat-flux', units: 'W/m2', timeSupport: 'interval-mean' });
    expect(lift.inputs.tempK).toMatchObject({ units: 'K', dimensions: 'level-cell', timeSupport: 'valid-time' });
    expect([LIFT_METHOD_PARAMETERS, LIFT_METHOD.requiredInputs, LIFT_METHOD.inputs.terrainM].map(value => Object.isFrozen(value))).toEqual([true, true, true]);
  });

  it('describes per-column model-level pressure and omits precipitation for ICON-EU lift-only product', () => {
    const descriptors = createProductDescriptors(SPLIT_PRODUCT);
    expect(Object.keys(descriptors.layers)).toEqual(['usable-lift-msl', 'usable-lift-agl']);
    expect(Object.keys(descriptors.methods)).toEqual(['dry-lenschow-1p2-model-levels-v2']);
    const lift = descriptors.methods[MODEL_LEVEL_LIFT_METHOD.id]!;
    expect(lift.requiredInputs).toEqual(['terrainM', 'surfacePressurePa', 'temp2mK', 'specificHumidity2mKgKg', 'sensibleHeatFluxWm2', 'latentHeatFluxWm2', 'pressurePa', 'hgtM', 'tempK']);
    expect(lift.inputs.pressurePa).toEqual({ id: 'pressurePa', quantity: 'air-pressure', units: 'Pa', dimensions: 'level-cell',
      verticalReference: 'terrain-following model levels', timeSupport: 'valid-time', missingness: 'explicit-cell-mask' });
    expect(Object.isFrozen(MODEL_LEVEL_LIFT_METHOD.requiredInputs)).toBe(true);
  });

  it.each([INDEXED_PRODUCT, SPLIT_PRODUCT])('resolves every current $modelId method ID to its exact input descriptor', product => {
    const descriptors = createProductDescriptors(product);
    const ids = product.layers.map(layer => descriptors.layers[layer].methodId);
    for (const id of ids) expect(METHODS[id as keyof typeof METHODS]).toEqual(descriptors.methods[id]);
    expect(MODEL_LEVEL_LIFT_METHOD.id).not.toBe(LIFT_METHOD.id);
    expect(METHODS[LIFT_METHOD.id].requiredInputs).toContain('pressureLevelsHpa');
    expect(METHODS[MODEL_LEVEL_LIFT_METHOD.id].requiredInputs).toContain('pressurePa');
  });

  it('retains historic ICON snapshots under their original shared ID without rewriting their inputs', () => {
    const stored = createProductDescriptors(SPLIT_PRODUCT), historic = stored.methods[MODEL_LEVEL_LIFT_METHOD.id];
    delete stored.methods[MODEL_LEVEL_LIFT_METHOD.id];
    historic.id = LIFT_METHOD.id;
    stored.methods[LIFT_METHOD.id] = historic;
    for (const layer of Object.values(stored.layers)) layer.methodId = LIFT_METHOD.id;
    const parsed = descriptorSchema.parse(stored);
    expect(parsed).toEqual(stored);
    expect(parsed.methods[LIFT_METHOD.id].requiredInputs).toContain('pressurePa');
    expect(parsed.methods[LIFT_METHOD.id].requiredInputs).not.toContain('pressureLevelsHpa');
  });

  it('admits only the needed precipitation definition beside one lift layer', () => {
    const descriptors = createProductDescriptors({ ...INDEXED_PRODUCT, layers: ['usable-lift-msl', 'precip-rate'] });
    expect(Object.keys(descriptors.methods)).toEqual([descriptors.layers['usable-lift-msl']!.methodId, 'trailing-precipitation-rate-v2']);
    expect(descriptors.methods[PRECIPITATION_ALL_HOURS_METHOD.id]?.requiredInputs).toEqual(['precipitationMmPerHour']);
    expect(Object.values(descriptors.methods[PRECIPITATION_ALL_HOURS_METHOD.id]!.inputs)).toEqual([
      { id: 'precipitationMmPerHour', quantity: 'liquid-water-equivalent-precipitation-rate', units: 'mm/h', dimensions: 'cell', verticalReference: 'surface', timeSupport: 'interval-mean', missingness: 'explicit-cell-mask' }
    ]);
  });

  it('reads a retained definition without requiring current constants, normalization or an executable kernel', () => {
    const stored = createProductDescriptors(INDEXED_PRODUCT), previous = stored.methods[LIFT_METHOD.id];
    Object.assign(previous.parameters, { sinkRateMps: 1.3, kelvinOffset: 0 });
    Object.assign(previous.inputs.temp2mK, { units: 'degC', quantity: 'historical-temperature-convention' });
    previous.id = 'retained-dry-column-v0';
    delete stored.methods[LIFT_METHOD.id];
    stored.methods[previous.id] = previous;
    for (const layer of ['usable-lift-msl', 'usable-lift-agl'] as const) stored.layers[layer].methodId = previous.id;
    expect(descriptorSchema.parse(stored).methods[previous.id]).toEqual(previous);
    expect(LIFT_METHOD_PARAMETERS.sinkRateMps).toBe(1.2);
  });

  it('rejects absent, misbound, incomplete or structurally invalid method descriptors', () => {
    const invalid = (mutate: (value: ReturnType<typeof JSON.parse>) => void) => {
      const descriptor = JSON.parse(JSON.stringify(createProductDescriptors(INDEXED_PRODUCT)));
      mutate(descriptor);
      expect(descriptorSchema.safeParse(descriptor).success).toBe(false);
    };
    invalid(value => { delete value.methods; });
    invalid(value => { delete value.methods[LIFT_METHOD.id]; });
    invalid(value => { value.layers['usable-lift-msl'].methodId = PRECIPITATION_ALL_HOURS_METHOD.id; });
    invalid(value => { value.methods[LIFT_METHOD.id].requiredInputs.pop(); });
    invalid(value => { value.methods[LIFT_METHOD.id].requiredInputs[1] = value.methods[LIFT_METHOD.id].requiredInputs[0]; });
    invalid(value => { delete value.methods[LIFT_METHOD.id].inputs.surfacePressurePa; });
    invalid(value => { value.methods[LIFT_METHOD.id].inputs.surfacePressurePa.id = 'temp2mK'; });
    invalid(value => { value.methods[LIFT_METHOD.id].inputs.temp2mK.units = ''; });
    invalid(value => { value.methods[LIFT_METHOD.id].inputs.temp2mK.dimensions = 'unknown'; });
    invalid(value => { value.methods[LIFT_METHOD.id].parameters.sinkRateMps = NaN; });
    invalid(value => { delete value.methods[LIFT_METHOD.id].parameters; });
    invalid(value => { value.methods[LIFT_METHOD.id].parameters['unsafe parameter key'] = 1; });
  });
});

describe('native method metadata', () => {
  it.each([
    { model: 'gfs', pressure: 'pressureLevelsHpa', otherPressure: 'pressurePa', gust: 'valid-time', storm: ['precipitationMmPerHour', 'capeJkg', 'capeMostUnstableJkg'], bands: true, visibility: true },
    { model: 'icon-eu', pressure: 'pressurePa', otherPressure: 'pressureLevelsHpa', gust: 'interval-maximum', storm: ['precipitationMmPerHour', 'capeJkg'], bands: true, visibility: false },
    { model: 'rrfs', pressure: 'pressureLevelsHpa', otherPressure: 'pressurePa', gust: 'valid-time', storm: ['precipitationMmPerHour', 'capeJkg', 'capeMostUnstableJkg', 'lightningThreat'], bands: false, visibility: true }
  ] as const)('binds the full production $model registry to its physical inputs', ({ model, pressure, otherPressure, gust, storm, bands, visibility }) => {
    const product = getProduct(model)!, descriptors = createWholeDomainDescriptors(product);
    expect(product.layers).toHaveLength((bands ? 29 : 27) + (visibility ? 1 : 0));
    const vis = descriptors.layers.visibility, visMethod = vis && descriptors.methods[vis.methodId]!;
    expect(visMethod && [visMethod.id, visMethod.requiredInputs, visMethod.outputs, visMethod.spatialSupport])
      .toEqual(visibility ? ['native-visibility-v1', ['visibilityM'], ['visibility'], 'column'] : undefined);
    const cloud = descriptors.layers['cloud-cover-high'], method = cloud && descriptors.methods[cloud.methodId]!;
    expect(method && [method.id, method.requiredInputs, method.outputs, method.spatialSupport])
      .toEqual(bands ? ['native-cloud-bands-v1', ['cloudMidPct', 'cloudHighPct'], ['cloud-cover-mid', 'cloud-cover-high'], 'column'] : undefined);
    const level = descriptors.methods[descriptors.layers['storm-level']!.methodId]!;
    expect([level.id, level.requiredInputs, Object.keys(level.inputs)]).toEqual(['native-storm-level-v2', storm, storm]);
    for (const layer of ['thermal-velocity', 'bl-mean-wind-u', 'bl-mean-wind-v', 'bl-convergence', 'bl-terrain-w', 'bl-wind-convergence', 'bl-w'] as const) {
      const method = descriptors.methods[descriptors.layers[layer]!.methodId]!;
      expect(method.requiredInputs).toContain(pressure);
      expect(method.requiredInputs).not.toContain(otherPressure);
    }
    const layer = descriptors.layers['wind-gust-10m']!, rating = descriptors.layers['star-rating']!;
    expect([layer.timeSupport, descriptors.methods[layer.methodId]!.inputs.gust10mMps!.timeSupport,
      descriptors.methods[rating.methodId]!.inputs.gust10mMps!.timeSupport]).toEqual([gust, gust, gust]);
    expect(descriptorSchema.safeParse(descriptors).success).toBe(true);
  });

  it.each(['isobaric', 'model-levels'] as const)('binds %s pressures and every actual dependency within descriptor bounds', coordinate => {
    const methods = NATIVE_METHODS_BY_VERTICAL_COORDINATE[coordinate];
    const pressure = coordinate === 'isobaric' ? 'pressureLevelsHpa' : 'pressurePa';
    const otherPressure = coordinate === 'isobaric' ? 'pressurePa' : 'pressureLevelsHpa';
    for (const method of Object.values(methods)) {
      expect(methodDescriptorSchema.safeParse(method).success).toBe(true);
      expect(method.requiredInputs).not.toContain(otherPressure);
      expect(Object.isFrozen(method)).toBe(true);
    }
    expect(methods.soaring.requiredInputs).toContain(pressure);
    expect(methods.wind.requiredInputs).toContain(pressure);
    expect(methods.cloud.requiredInputs).not.toContain(pressure);
    for (const group of ['soaring', 'wind'] as const) {
      expect(methods[group].requiredInputs).toEqual(expect.arrayContaining(['terrainM', 'temp2mK', 'sensibleHeatFluxWm2', 'latentHeatFluxWm2', 'pblHeightM', 'hgtM', 'tempK']));
    }
    expect(methods.cloud.outputs).toEqual(['surface-lcl-msl']);
    expect(methods.surface.outputs).toContain('cape-jkg');
    expect(nativeMethodForLayer('precip-rate', coordinate)).toBeUndefined();
  });

  it('publishes the exact thresholds used by native physical decisions', () => {
    expect(NATIVE_METHOD_PARAMETERS).toMatchObject({ nearSaturationSpreadC: 0.5, overdevelopmentRelativeHumidityPercent: 85, minimumLevelAglM: 20,
      mixedLayerPoissonExponent: 0.2854, cloudCapSinkRateMps: 1, lenschowScale: 4, lenschowShape: 0.8, lenschowPeakZeta: 0.3125 });
    expect(NATIVE_METHOD_PARAMETERS).not.toHaveProperty('sourceWindHeightAglM');
    expect(NATIVE_METHOD_PARAMETERS).not.toHaveProperty('boundaryLayerWindAnchorAglM');
    expect(nativeMethodForLayer('bl-mean-wind-u', 'isobaric')!.caveats.join(' ')).toContain('10 m vector anchored at ground');
    for (const [key, parameter] of Object.entries(NATIVE_DIAGNOSTIC_PARAMETERS)) expect(NATIVE_METHOD_PARAMETERS).toHaveProperty(key, parameter);
    const basis = { thermalTopM: 2000, mixedLayerLclM: 1500, thermalVelocityMps: 1 };
    const threshold = NATIVE_METHOD_PARAMETERS.overdevelopmentRelativeHumidityPercent;
    expect([threshold - 0.01, threshold].map(thermalTopRhPercent => deriveSoaringViews({ ...basis, thermalTopRhPercent }).overdeveloped))
      .toEqual([false, true]);
  });

  it('retains exact wind height, pressure and source parcel meanings', () => {
    expect(NORMALIZED_INPUTS.u10mMps).toMatchObject({ quantity: 'eastward-wind', verticalReference: '10 m model AGL', timeSupport: 'valid-time' });
    expect([NORMALIZED_INPUTS.gust10mMps.timeSupport, NORMALIZED_INPUTS.capeJkg.verticalReference])
      .toEqual(['valid-time', 'source parcel declared in provenance']);
  });

  it('declares the all-hour precipitation method', () => {
    expect(METHODS[PRECIPITATION_ALL_HOURS_METHOD.id]).toBe(PRECIPITATION_ALL_HOURS_METHOD);
    expect(PRECIPITATION_ALL_HOURS_METHOD.id).toBe('trailing-precipitation-rate-v2');
    expect(PRECIPITATION_ALL_HOURS_METHOD.parameters).not.toHaveProperty('minimumSolarElevationDeg');
    expect(PRECIPITATION_ALL_HOURS_METHOD.caveats[1]).toContain('every retained forecast time');
    expect(methodDescriptorSchema.safeParse(PRECIPITATION_ALL_HOURS_METHOD).success).toBe(true);
  });
});

it.each([INDEXED_PRODUCT, SPLIT_PRODUCT])('includes native cloud support on the $modelId terrain-column method', product => {
  const coordinate = product.capabilities.verticalCoordinate;
  const method = TERRAIN_COLUMN_METHODS_BY_VERTICAL_COORDINATE[coordinate];
  expect(terrainColumnMethodForProduct(product)).toBe(method);
  expect(method.requiredInputs).toContain('nativeCloudSupport');
  expect(method.inputs.nativeCloudSupport).toMatchObject({ quantity: 'native-cloud-support-flags', units: 'code', verticalReference: 'native model column' });
  expect(method.caveats.at(-1)).toMatch(/Cloud support.*greatest weight.*lowest row-major index/);
  expect(TERRAIN_CLEARANCE_METHOD.caveats).toContain(method.caveats.at(-1));
  expect(methodDescriptorSchema.safeParse(method).success).toBe(true);
  expect(METHODS[method.id]).toBe(method);
});

describe('flux time support', () => {
  it('describes HRDPS instantaneous fluxes as valid-time snapshots end to end and leaves other models alone', () => {
    const hrdps = getProduct('hrdps')!, descriptors = createWholeDomainDescriptors(hrdps);
    const fluxLayers = ['sensible-heat-flux', 'latent-heat-flux', 'thermal-velocity', 'thermal-top-msl', 'usable-lift-msl', 'usable-lift-agl'] as const;
    expect(fluxLayers.map(layer => descriptors.layers[layer]!.timeSupport)).toEqual(fluxLayers.map(() => 'valid-time'));
    for (const method of Object.values(descriptors.methods)) {
      for (const input of ['sensibleHeatFluxWm2', 'latentHeatFluxWm2']) if (method.inputs[input]) expect(method.inputs[input]!.timeSupport).toBe('valid-time');
    }
    for (const model of ['gfs', 'icon-eu', 'rrfs'] as const) {
      const other = createWholeDomainDescriptors(getProduct(model)!);
      expect([other.layers['sensible-heat-flux']!.timeSupport, other.layers['thermal-velocity']!.timeSupport,
        other.methods[other.layers['usable-lift-msl']!.methodId]!.inputs.sensibleHeatFluxWm2!.timeSupport])
        .toEqual(['interval-mean', 'interval-flux-endpoint-profile', 'interval-mean']);
    }
  });
});
