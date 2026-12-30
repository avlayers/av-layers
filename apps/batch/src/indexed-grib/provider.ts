import type { ModelDefinition } from '@av/contracts';
import type { AuxiliaryRequirements } from '@av/forecast/direct-scalars';
import type { ResolvableForecastProvider } from '../provider.js';
import { indexedSource } from './source.js';

export function createIndexedGribProvider(model: ModelDefinition, requirements?: AuxiliaryRequirements): ResolvableForecastProvider {
  const source = indexedSource(model, requirements);
  const rotatesWinds = source.grid.kind === 'lambert-conformal' && Boolean(source.upstream.auxSurface?.u10mMps || source.upstream.auxLevels?.uWindMps);
  const scheduledAuxLevelSlots = Object.values(source.upstream.auxLevels ?? {}).reduce(
    (sum, spec) => sum + source.pressureLevels.filter(level => !spec?.products || spec.products.includes(source.levelProducts.get(level)!)).length,
    0,
  );
  return { id: model.source.configurationId, provider: source.upstream.provider,
    maxLevels: model.capabilities.maxVerticalLevels,
    sourceMappingBytesPerCell: rotatesWinds ? 2 * Float64Array.BYTES_PER_ELEMENT : 0,
    auxiliarySurfaceFields: Object.keys(source.upstream.auxSurface ?? {}).length,
    auxiliaryLevelFields: source.pressureLevels.length ? Math.ceil(scheduledAuxLevelSlots / source.pressureLevels.length) : 0,
    async resolveCycle(options) {
      options.signal?.throwIfAborted();
      const { validateCycle } = await import('./fields.js');
      const { admitIndexedGribRun, discoverIndexedGribRun } = await import('./discover.js');
      if (options.cycle !== undefined) return admitIndexedGribRun(source, validateCycle(source, options.cycle), options);
      return validateCycle(source, await discoverIndexedGribRun(source, options));
    },
    async open(options) { return (await import('./acquire.js')).createIndexedGribAcquisitionSession(source, options); }
  };
}
