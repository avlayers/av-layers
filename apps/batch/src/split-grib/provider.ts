import type { ModelDefinition } from '@av/contracts';
import type { AuxiliaryRequirements } from '@av/forecast/direct-scalars';
import type { ResolvableForecastProvider } from '../provider.js';
import { splitSource } from './source.js';

export function createSplitGribProvider(model: ModelDefinition, requirements?: AuxiliaryRequirements): ResolvableForecastProvider {
  const source = splitSource(model, requirements);
  const rotatesWinds = source.grid.kind === 'rotated-latlon' && Boolean(source.upstream.auxSurface?.u10mMps || source.upstream.auxLevels?.uWindMps);
  return { id: model.source.configurationId, provider: source.upstream.provider,
    maxLevels: model.capabilities.maxVerticalLevels, directTargets: true,
    retainedGeometryFields: source.modelLevels.length + 1,
    sourceMappingBytesPerCell: source.upstream.nativeGrid ? Uint32Array.BYTES_PER_ELEMENT : rotatesWinds ? 2 * Float32Array.BYTES_PER_ELEMENT : 0,
    auxiliarySurfaceFields: Object.keys({ ...source.upstream.auxSurface, ...source.upstream.derivedSurface }).length,
    // Half-level w also decodes one more level than its output into scratch buffers before averaging: count it twice.
    auxiliaryLevelFields: Object.values(source.upstream.auxLevels ?? {}).reduce((count, spec) => count + (spec.kind === 'half-level' ? 2 : 1), 0),
    async resolveCycle(options) {
      options.signal?.throwIfAborted();
      const { validateSplitGribCycle } = await import('./fields.js');
      if (options.cycle !== undefined) {
        const cycle = validateSplitGribCycle(source, options.cycle);
        const { admitSplitGribRun } = await import('./discover.js');
        return validateSplitGribCycle(source, (await admitSplitGribRun(source, cycle, options)).cycle);
      }
      const { discoverSplitGribRun } = await import('./discover.js');
      return validateSplitGribCycle(source, (await discoverSplitGribRun(source, options)).cycle);
    },
    async proveInputs(options) { return (await import('../input-proof.js')).proveForecastInputs(model, this, options); },
    async open(options) { return (await import('./acquire.js')).createSplitGribAcquisitionSession(source, options); }
  };
}
