import { describe, expect, it } from 'vitest';
import { PRODUCTS } from '@av/contracts/models';
import { VISIBILITY_MODELS } from '@av/contracts/model-options';
import { createWholeDomainDescriptors, descriptorSchema, manifestV5Schema, PROFILE_HEADER_BYTES, PROFILE_LEVEL_BYTES, PROFILE_PACK_FORMAT, SAMPLE_BLOCK_SIZE,
  projectClientManifest, weatherFieldDefinition, weatherFieldDefinitionSchema, WEATHER_LAYER_IDS, acceptDirectScalar, DIRECT_SCALAR_BOUNDARY } from './index.js';
import { fixtureManifestV5 } from '~tests/forecast-fixture.js';
import contract from '../schemas/wrf-zarr-v3.schema.json' with { type: 'json' };

describe('weather field definitions', () => {
  it('publishes version 1 definitions for the four fields on every configured model', () => {
    for (const product of PRODUCTS) {
      const descriptors = createWholeDomainDescriptors(product);
      for (const layer of WEATHER_LAYER_IDS) {
        const definition = weatherFieldDefinition(product.modelId, layer);
        if (!product.layers.includes(layer)) {
          // WRF models carry a dual-read visibility definition before models.json enables the layer.
          const wrfDualReadVisibility = layer === 'visibility' && product.upstream.protocol === 'wrf-zarr-v3';
          if (wrfDualReadVisibility) expect(weatherFieldDefinitionSchema.parse(definition)).toEqual(definition);
          else expect(definition).toBeUndefined();
          expect(descriptors.layers[layer]).toBeUndefined();
          continue;
        }
        expect(definition?.version).toBe(1);
        expect(weatherFieldDefinitionSchema.parse(definition)).toEqual(definition);
        expect(descriptors.layers[layer].definition).toEqual(definition);
        expect(descriptorSchema.parse(descriptors).layers[layer].definition).toEqual(definition);
      }
    }
    expect(weatherFieldDefinition('gfs', 'cape-jkg')).toMatchObject({ id: 'noaa-gfs-surface-cape-v1', parcel: 'surface-based', sourceParameter: 'CAPE', sourceLevel: 'surface' });
    expect(weatherFieldDefinition('icon-eu', 'cape-jkg')).toMatchObject({ parcel: 'mixed-layer', sourceParameter: 'CAPE_ML' });
    expect(weatherFieldDefinition('rrfs', 'cloud-cover-total')).toMatchObject({ sourceLevel: 'entire atmosphere (considered as a single layer)' });
    expect(weatherFieldDefinition('hrdps', 'precip-rate')).toMatchObject({ id: 'eccc-hrdps-apcp-accum1h-v1', sourceParameter: 'APCP-Accum1h_Sfc', sourceLevel: 'surface' });
    expect(weatherFieldDefinition('hrdps', 'cloud-cover-total')).toMatchObject({ id: 'eccc-hrdps-tcdc-total-v1', sourceParameter: 'TCDC_Sfc', sourceLevel: 'entire-atmosphere' });
    expect(weatherFieldDefinition('hrdps', 'cape-jkg')).toMatchObject({ id: 'eccc-hrdps-surface-cape-v1', parcel: 'surface-based', sourceParameter: 'CAPE_Sfc', sourceLevel: 'surface' });
    expect(weatherFieldDefinition('hrdps', 'cloud-cover-low')).toBeUndefined();
    const wrfCape = weatherFieldDefinition('av-wrf', 'cape-jkg');
    const wrfLow = weatherFieldDefinition('av-wrf', 'cloud-cover-low');
    expect(wrfCape?.kind === 'cape' ? wrfCape.producerDefinition : undefined).toBe(contract.capeParcelDefinition);
    expect(wrfLow?.kind === 'cloud-cover' ? wrfLow.algorithmId : undefined).toBe(contract.lowCloudDefinition);
    expect(weatherFieldDefinition('wrf-va-1km', 'cape-jkg')).toEqual(wrfCape);
    expect(weatherFieldDefinition('wrf-va-1km', 'cloud-cover-low')).toEqual(wrfLow);
    const wrfVis = weatherFieldDefinition('av-wrf', 'visibility');
    expect(wrfVis).toEqual({
      version: 1, id: 'av-wrf-visibility-m-v1', kind: 'visibility',
      sourceParameter: contract.fields.find(f => f.name === 'visibility_m')!.name, instantaneous: true
    });
    expect(weatherFieldDefinition('wrf-va-1km', 'visibility')).toEqual(wrfVis);
    expect(weatherFieldDefinition('wrf-nz-alps-1p5km', 'visibility')).toEqual(wrfVis);
    expect(VISIBILITY_MODELS).toEqual(['gfs', 'rrfs']);
  });

  it('rejects negative gusts, preserves calm and keeps missing inputs distinct', () => {
    const gust = (v: number | null) => acceptDirectScalar('wind-gust-10m', v);
    expect(gust(-1e-5)).toEqual({ value: null, invalid: true });
    for (const value of [0, 8]) expect(gust(value)).toEqual({ value, invalid: false });
    for (const value of [null, NaN, Infinity, -Infinity]) expect(gust(value)).toEqual({ value: null, invalid: false });
    expect(acceptDirectScalar('wind-10m-u', -1)).toEqual({ value: -1, invalid: false });
    expect(acceptDirectScalar('visibility', -1)).toEqual({ value: null, invalid: true });
    expect(acceptDirectScalar('visibility', -DIRECT_SCALAR_BOUNDARY / 2)).toEqual({ value: 0, invalid: false });
    expect(acceptDirectScalar('visibility', 24_135)).toEqual({ value: 24_135, invalid: false });
    expect(acceptDirectScalar('visibility', 99_999)).toEqual({ value: 60_000, invalid: false });
    expect(acceptDirectScalar('visibility', null)).toEqual({ value: null, invalid: false });
  });

  it('accepts cloud at the physical bounds, rejects values beyond the tolerance and reads negative CAPE as none', () => {
    const B = DIRECT_SCALAR_BOUNDARY, rejected = { value: null, invalid: true };
    expect(([['cloud-cover-total', 0], ['cloud-cover-low', 100], ['cloud-cover-total', 100.1], ['cloud-cover-low', -1], ['cloud-cover-total', null],
      ['cape-jkg', 0], ['cape-jkg', -1], ['cape-jkg', -2]] as const).map(([layer, value]) => acceptDirectScalar(layer, value)))
      .toEqual([{ value: 0, invalid: false }, { value: 100, invalid: false }, rejected, rejected, { value: null, invalid: false },
        { value: 0, invalid: false }, { value: 0, invalid: false }, rejected]);
    expect(([['cloud-cover-total', 100 + B], ['cloud-cover-total', Number.NaN], ['cape-jkg', 1e7], ['cape-jkg', -B], ['mslp-hpa', 1013]] as const)
      .map(([layer, value]) => acceptDirectScalar(layer, value).invalid)).toEqual([false, false, false, false, false]);
    expect(acceptDirectScalar('cloud-cover-total', -B).value).toBe(-B);
    expect((['cloud-cover-mid', 'cloud-cover-high'] as const).flatMap(layer => [acceptDirectScalar(layer, 100), acceptDirectScalar(layer, 100.1), acceptDirectScalar(layer, -1)]))
      .toEqual([{ value: 100, invalid: false }, rejected, rejected, { value: 100, invalid: false }, rejected, rejected]);
  });
});

describe('client manifest projection', () => {
  function withExtra(place: 'suffix' | 'prefix') {
    const manifest = structuredClone(fixtureManifestV5({ layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate'] })) as unknown as {
      layers: string[];
      descriptors: { layers: Record<string, Record<string, unknown>>; methods: Record<string, { outputs: string[] }> };
      surfaces: Array<{ id: string; kind: string; layers: string[] }>;
    };
    const id = 'visibility-m';
    const methodId = 'native-middle-cloud-v1';
    const precip = manifest.descriptors.layers['precip-rate']!;
    const precipMethod = manifest.descriptors.methods[String(precip.methodId)]!;
    manifest.descriptors.methods[methodId] = { ...structuredClone(precipMethod), id: methodId, outputs: [id] } as { outputs: string[] };
    manifest.descriptors.layers[id] = {
      ...precip, id, label: 'Middle cloud', quantity: 'cloud-cover-middle', units: '%', methodId, delivery: 'samples-only', palette: undefined,
      definition: { version: 1, id: 'sample-middle-cloud-v1', kind: 'cloud-cover' }
    };
    const native = manifest.surfaces.find(surface => surface.kind === 'native')!;
    const samples = (native as unknown as { samples: { channelCount: number; format: string; shards: Array<{ storedCells: number; bytes: number; frameCount?: number }> } }).samples;
    const previous = native.layers.length;
    if (place === 'suffix') {
      manifest.layers.push(id);
      native.layers.push(id);
    } else {
      manifest.layers.unshift(id);
      native.layers.unshift(id);
    }
    samples.channelCount = samples.channelCount / previous * native.layers.length;
    for (const shard of samples.shards) {
      shard.bytes = shard.storedCells * Number(shard.frameCount) * native.layers.length * 5;
    }
    (manifest as unknown as { method: { id: string } }).method.id = [...new Set(manifest.layers.map(layer => String(manifest.descriptors.layers[layer]?.methodId)))].join('+');
    return { manifest, id, methodId, native };
  }

  it('keeps an appended sample-only scalar and still parses the known fields', () => {
    const { manifest, id, methodId, native } = withExtra('suffix');
    expect(manifestV5Schema.safeParse(manifest).success).toBe(false);
    const projected = projectClientManifest(manifest);
    expect(projected.manifest.layers).toEqual(['usable-lift-msl', 'usable-lift-agl', 'precip-rate']);
    expect(projected.manifest.descriptors.layers[id]).toBeUndefined();
    expect(projected.manifest.descriptors.methods[methodId]).toBeUndefined();
    expect(projected.extraScalars).toMatchObject([{ id, descriptor: { definition: { version: 1, id: 'sample-middle-cloud-v1' } }, method: { outputs: [id] } }]);
    expect(projected.manifest.surfaces.find(surface => surface.kind === 'native')!.layers).toEqual(['precip-rate']);
    expect(projected.publication?.surfaces.find(surface => surface.id === native.id)?.layers).toEqual(['precip-rate', id]);
    expect(projected.publication?.method.id).toContain(methodId);
    expect(projected.manifest.method.id.includes(methodId)).toBe(false);
    expect(projected.extraScalars.map(field => field.id)).toEqual([id]);
    expect(projected.manifest.surfaces.find(surface => surface.id === native.id)?.layers).toEqual(['precip-rate']);
  });

  it('rejects an extra scalar inserted ahead of a known layer and an unknown sample codec', () => {
    expect(() => projectClientManifest(withExtra('prefix').manifest)).toThrow('Unsupported scalar layout');
    const { manifest } = withExtra('suffix');
    const native = manifest.surfaces.find(surface => surface.kind === 'native')!;
    (native as unknown as { samples: { format: string } }).samples.format = 'future-pack';
    expect(() => projectClientManifest(manifest)).toThrow('Unsupported contract');
  });

  it('rejects an extra whose method, identity, or original sample dimensions are incomplete', () => {
    const incomplete = withExtra('suffix');
    incomplete.manifest.descriptors.methods[incomplete.methodId] = { outputs: [incomplete.id] };
    expect(() => projectClientManifest(incomplete.manifest)).toThrow('Unsupported contract');
    const renamed = withExtra('suffix');
    renamed.manifest.descriptors.layers[renamed.id]!.id = 'visibility-km';
    expect(() => projectClientManifest(renamed.manifest)).toThrow('Unsupported contract');
    const dimensions = withExtra('suffix');
    const fine = dimensions.manifest.surfaces.find(surface => surface.kind === 'fine') as unknown as { samples: { channelCount: number; shards: Array<{ bytes: number }> } };
    fine.samples.channelCount = 999999;
    fine.samples.shards[0]!.bytes = -1;
    expect(() => projectClientManifest(dimensions.manifest)).toThrow('Unsupported contract');
  });

  function withoutStorageShards(source: Record<string, unknown>) {
    const copy = structuredClone(source) as {
      surfaces: Array<{
        samples: { shards?: Array<{ group: number; firstFrame: number; frameCount: number }>; groups?: Array<{ firstFrame: number; frameCount: number }> };
        profiles?: { groups: Array<{ firstFrame: number; frameCount: number; shards?: unknown }> };
      }>;
    };
    for (const surface of copy.surfaces) {
      const seen = new Set<number>();
      surface.samples.groups = [];
      for (const shard of surface.samples.shards ?? []) {
        if (seen.has(shard.group)) continue;
        seen.add(shard.group);
        surface.samples.groups.push({ firstFrame: shard.firstFrame, frameCount: shard.frameCount });
      }
      delete surface.samples.shards;
      if (surface.profiles) {
        surface.profiles.groups = surface.profiles.groups.map(({ firstFrame, frameCount }) => ({ firstFrame, frameCount }));
      }
    }
    return copy;
  }

  it('accepts a manifest without storage shards, including with an appended unknown scalar', () => {
    const base = structuredClone(fixtureManifestV5({ layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate'] })) as unknown as Record<string, unknown>;
    const native = (base.surfaces as Array<Record<string, unknown>>).find(s => s.kind === 'native')!;
    const samples = native.samples as { coverageHash: string; blockCount: number; storedCells: number };
    const frames = (base.frames as unknown[]).length;
    const recordBytes = PROFILE_HEADER_BYTES + 4 * PROFILE_LEVEL_BYTES;
    native.profiles = {
      format: PROFILE_PACK_FORMAT, blockSize: SAMPLE_BLOCK_SIZE, levelCount: 4, recordBytes,
      coverageHash: samples.coverageHash, blockCount: samples.blockCount, storedCells: samples.storedCells,
      groups: [{
        firstFrame: 0, frameCount: frames,
        shards: [{
          firstBlock: 0, blockCount: samples.blockCount, storedCells: samples.storedCells,
          bytes: samples.storedCells * frames * recordBytes,
          key: `builds/${base.model}/${base.buildId}/surfaces/${native.id}/profiles/g0-b0.bin`, sha256: 'a'.repeat(64)
        }]
      }]
    };
    (base.tool as Record<string, unknown>).profileDewpointReference = 'liquid-vapor-pressure';

    const longProjected = projectClientManifest(base);
    const short = withoutStorageShards(base);
    expect(manifestV5Schema.safeParse(short).success).toBe(false);
    const shortProjected = projectClientManifest(short);
    expect(shortProjected.manifest.layers).toEqual(longProjected.manifest.layers);
    const shortNative = shortProjected.manifest.surfaces.find(s => s.kind === 'native')!;
    expect('groups' in shortNative.samples && shortNative.samples.groups).toEqual([{ firstFrame: 0, frameCount: frames }]);
    expect('shards' in shortNative.samples).toBe(false);
    expect(shortNative.profiles?.levelCount).toBe(4);
    expect(shortNative.profiles?.groups).toEqual([{ firstFrame: 0, frameCount: frames }]);

    const { manifest: extraLong, id, methodId } = withExtra('suffix');
    const extraShort = withoutStorageShards(extraLong as unknown as Record<string, unknown>);
    const projectedExtra = projectClientManifest(extraShort);
    expect(projectedExtra.manifest.layers).toEqual(['usable-lift-msl', 'usable-lift-agl', 'precip-rate']);
    expect(projectedExtra.manifest.descriptors.layers[id]).toBeUndefined();
    expect(projectedExtra.manifest.descriptors.methods[methodId]).toBeUndefined();
    expect(projectedExtra.extraScalars.map(field => field.id)).toEqual([id]);
    expect(projectedExtra.publication?.method.id).toContain(methodId);

    const badGap = structuredClone(short);
    badGap.surfaces[0]!.samples.groups = [{ firstFrame: 1, frameCount: frames }];
    expect(() => projectClientManifest(badGap)).toThrow('latest response does not match contract schema');

    const both = structuredClone(short);
    both.surfaces[0]!.samples.shards = (base.surfaces as Array<{ samples: { shards: Array<{ group: number; firstFrame: number; frameCount: number }> } }>)[0]!.samples.shards;
    expect(() => projectClientManifest(both)).toThrow('latest response does not match contract schema');

    const badExtraChannels = structuredClone(extraShort);
    (badExtraChannels.surfaces[0]!.samples as unknown as { channelCount: number }).channelCount = 999999;
    expect(() => projectClientManifest(badExtraChannels)).toThrow('Unsupported contract');
  });
});
