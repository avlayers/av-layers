import z from 'zod';
import { LIFT_METHOD, LIFT_METHODS_BY_VERTICAL_COORDINATE, METHODS, terrainColumnMethodForProduct, nativeMethodForLayer } from './methods.js';
import { weatherFieldDefinition } from './field-definitions.js';
import { isConvergenceLayer, isStarRatingLayer, LAYERS, PALETTES, type LayerId, type LayerSpec } from './layers.js';
import type { ProductDefinition } from './product.js';
import { descriptorSchema, recipeIdentitySchema } from './publication.js';
import { methodDescriptorSchema } from './method-schemas.js';
import { MAX_SAMPLE_VALUES } from './format.js';

export function createRecipeIdentity(product: ProductDefinition, hash: string, sourceRevision = 'fixture', sourceDirty = false, lockHash = hash): z.infer<typeof recipeIdentitySchema> {
  return recipeIdentitySchema.parse({ id: product.id, hash, source: product.source, sourceRevision, sourceDirty, lockHash });
}
function methodForLayer(product: Pick<ProductDefinition, 'capabilities'>, layer: LayerId) {
  const native = nativeMethodForLayer(layer, product.capabilities.verticalCoordinate);
  if (native) return native;
  const method = METHODS[LAYERS[layer].methodId as keyof typeof METHODS];
  if (!method) throw new Error(`Unknown method for ${layer}`);
  return method.id === LIFT_METHOD.id ? LIFT_METHODS_BY_VERTICAL_COORDINATE[product.capabilities.verticalCoordinate] : method;
}
export function createProductMethodId(product: Pick<ProductDefinition, 'layers' | 'capabilities'>): string {
  return [...new Set(product.layers.map(id => methodForLayer(product, id).id))].join('+');
}
const FLUX_INPUTS = ['sensibleHeatFluxWm2', 'latentHeatFluxWm2'];
const instantaneousField = z.looseObject({ statistic: z.never().optional() });
/** Split GRIB fluxes without a statistic are instantaneous (template 4.0, e.g. HRDPS `SHTFL_Sfc`/`LHTFL_Sfc`). */
function instantaneousFluxes(product: ProductDefinition): boolean {
  return z.object({ upstream: z.object({ protocol: z.literal('split-grib2'), fields: z.object({ sensibleHeatFlux: instantaneousField, latentHeatFlux: instantaneousField }) }) }).safeParse(product).success;
}
/** Describes a method's flux inputs as valid-time snapshots instead of interval means. */
function snapshotFluxInputs(raw: unknown): unknown {
  const method = methodDescriptorSchema.parse(raw);
  if (!FLUX_INPUTS.some(input => method.inputs[input])) return raw;
  return { ...method, inputs: Object.fromEntries(Object.entries(method.inputs).map(([key, input]) => [key, FLUX_INPUTS.includes(key) ? { ...input, timeSupport: 'valid-time' } : input])) };
}
export type LegacyConvergence = 'pre-upfit' | 'v1' | 'v2';
export interface DescriptorOptions {
  /**
   * Builds published before rain moved to map-data `fields` rendered `precip-rate` tiles with the `rain` palette.
   * Delete with the API's legacy acceptance once those builds have expired.
   */
  readonly legacyRainTiles?: boolean;
  /**
   * An earlier convergence method as retained builds describe it: `v2` filtered every field at 6 km before removing
   * the explained parts, `v1` published the whole layer mean with a 10 m terrain estimate, and `pre-upfit` also used
   * a 2 km, 0.7-weight filter and withheld wind convergence.
   * Delete each with the API's legacy acceptance once those builds have expired.
   */
  readonly legacyConvergence?: LegacyConvergence;
  /** Star rating version 1, which differs from today's in its id alone. Delete with the API's legacy acceptance once those builds have expired. */
  readonly legacyStarRating?: boolean;
}
const V1_CONVERGENCE_QUANTITIES: Partial<Record<LayerId, string>> = { 'bl-convergence': 'boundary-layer-mean-upward-air-velocity', 'bl-terrain-w': 'terrain-forced-upward-air-velocity' };
const V2_CONVERGENCE_INPUTS = ['uWindMps', 'vWindMps'], V2_CONVERGENCE_PARAMETERS = ['terrainDecayCells', 'minimumTerrainDecayM', 'aloftBaseAboveLayerM', 'aloftDepthM', 'minimumAloftSpanM', 'aloftCalmWindMps', 'aloftWaveWindMps', 'aloftReliefBlockM', 'aloftFlatReliefM', 'aloftWaveReliefM', 'maximumAloftRemovalSpacingM'];
const V3_CONVERGENCE_PARAMETERS = ['windConvergenceFilterSigmaM', 'aloftReachCells'];
const legacyConvergenceMethodId = (id: string, version: 1 | 2): string => id.replace(/-v\d+$/, `-v${version}`);
// Version 2's two method caveats, frozen as its builds published them.
const V2_CONVERGENCE_CAVEATS = [
  'Model vertical motion as omega, converted to hydrostatic w and pressure-weighted over [lowerDepthFraction h, h] above ground with the 10 m terrain-following w at ground; h is the 3x3 maximum PBL depth. A shallow, dark-and-stable or showery 3x3 is no-lift. Gaussian filter, sigma = max(filterWidthCells cells, minimumFilterSigmaM), over evaluated cells; under minimumFilterWeight of the in-domain kernel weight is no-lift. Wind convergence is -div of the 10 m wind with map factors.',
  'bl-convergence is the filtered mean less the larger of two same-sign parts, never past zero: the layer mean of level wind dot terrain slope times exp(-AGL / max(terrainDecayCells rows, minimumTerrainDecayM)), and, where rows are up to maximumAloftRemovalSpacingM apart, mean w over aloftDepthM above h + aloftBaseAboveLayerM (wave), weighted 0 to 1 by wind speed there (aloftCalmWindMps to aloftWaveWindMps) and by terrain relief over 3x3 aloftReliefBlockM blocks (aloftFlatReliefM to aloftWaveReliefM).'
];
const LEGACY_CONVERGENCE_CAVEAT = 'Hydrostatic w from omega, pressure-weighted over [lowerDepthFraction h, h] above ground with the 10 m terrain-following w at ground, h the 3x3 maximum model PBL depth; no-lift marks a shallow, dark-and-stable or showery 3x3. Each output is Gaussian-filtered (sigma = max(filterWidthCells cells, minimumFilterSigmaM)) over evaluated cells. Wind convergence is withheld.';
/** Today's convergence method descriptor rewritten as version 2 published it. */
function v2ConvergenceMethod(raw: unknown): z.infer<typeof methodDescriptorSchema> {
  const method = methodDescriptorSchema.parse(raw);
  const parameters = Object.fromEntries(Object.entries(method.parameters).filter(([key]) => !V3_CONVERGENCE_PARAMETERS.includes(key)));
  return { ...method, id: legacyConvergenceMethodId(method.id, 2), parameters: { ...parameters, minimumFilterSigmaM: 6000 },
    caveats: [...method.caveats.slice(0, -2), ...V2_CONVERGENCE_CAVEATS] };
}
/** Today's convergence method descriptor rewritten as an earlier generation published it. */
function legacyConvergenceMethod(raw: unknown, generation: LegacyConvergence): unknown {
  const method = v2ConvergenceMethod(raw), preUpfit = generation === 'pre-upfit';
  if (generation === 'v2') return method;
  const parameters = Object.fromEntries(Object.entries(method.parameters).filter(([key]) => !V2_CONVERGENCE_PARAMETERS.includes(key)));
  return { ...method, id: legacyConvergenceMethodId(method.id, 1),
    requiredInputs: method.requiredInputs.filter(input => !V2_CONVERGENCE_INPUTS.includes(input)),
    inputs: Object.fromEntries(Object.entries(method.inputs).filter(([key]) => !V2_CONVERGENCE_INPUTS.includes(key))),
    parameters: { ...parameters, terrainDecayMeanFactor: 0.375, ...(preUpfit ? { minimumFilterSigmaM: 2000, minimumFilterWeight: 0.7 } : {}) },
    // Version 2's last caveat describes its removal; the one before it is version 1's method text.
    caveats: [...method.caveats.slice(0, preUpfit ? -2 : -1), ...(preUpfit ? [LEGACY_CONVERGENCE_CAVEAT] : [])] };
}
function layerSpec(id: LayerId, options: DescriptorOptions): LayerSpec {
  const quantity = options.legacyConvergence && options.legacyConvergence !== 'v2' && V1_CONVERGENCE_QUANTITIES[id];
  if (quantity) return { ...LAYERS[id], quantity };
  if (id !== 'precip-rate' || !options.legacyRainTiles) return LAYERS[id];
  const { delivery: _delivery, ...spec } = LAYERS[id];
  return { ...spec, palette: 'rain' };
}
export function createProductDescriptors(product: ProductDefinition, options: DescriptorOptions = {}): z.infer<typeof descriptorSchema> {
  const layers = product.layers.map(id => {
    const definition = weatherFieldDefinition(product.modelId, id);
    return { ...layerSpec(id, options), methodId: methodForLayer(product, id).id, ...(definition ? { definition } : {}) };
  });
  const methods: Record<string, unknown> = Object.fromEntries(layers.map(layer => [layer.methodId, METHODS[layer.methodId as keyof typeof METHODS]]));
  // A build from before `bl-w` describes the convergence method without that output.
  if (!product.layers.includes('bl-w')) {
    for (const [id, value] of Object.entries(methods)) {
      const method = methodDescriptorSchema.parse(value);
      if (method.outputs.includes('bl-w')) methods[id] = { ...method, outputs: method.outputs.filter(output => output !== 'bl-w') };
    }
  }
  const maximumGust = z.object({ upstream: z.object({ auxSurface: z.object({ gust10mMps: z.object({ statistic: z.literal(2) }) }) }) }).safeParse(product).success;
  if (maximumGust) {
    const gust = layers.find(layer => layer.id === 'wind-gust-10m');
    if (gust) gust.timeSupport = 'interval-maximum';
    for (const [id, value] of Object.entries(methods)) {
      const method = methodDescriptorSchema.parse(value), input = method.inputs.gust10mMps;
      if (input) methods[id] = { ...method, inputs: { ...method.inputs, gust10mMps: { ...input, timeSupport: 'interval-maximum' } } };
    }
  }
  if (options.legacyConvergence) {
    for (const layer of layers) {
      if (!isConvergenceLayer(layer.id)) continue;
      const current = layer.methodId, method = methods[current];
      layer.methodId = legacyConvergenceMethodId(current, options.legacyConvergence === 'v2' ? 2 : 1);
      if (method) { delete methods[current]; methods[layer.methodId] = legacyConvergenceMethod(method, options.legacyConvergence); }
    }
  }
  if (options.legacyStarRating) {
    for (const layer of layers) {
      if (!isStarRatingLayer(layer.id)) continue;
      const current = layer.methodId, method = methods[current];
      layer.methodId = current.replace(/-v\d+$/, '-v1');
      if (method) { delete methods[current]; methods[layer.methodId] = { ...methodDescriptorSchema.parse(method), id: layer.methodId }; }
    }
  }
  if (instantaneousFluxes(product)) {
    // A snapshot flux paired with the valid-time profile is itself a valid-time product.
    for (const layer of layers) if (layer.id === 'sensible-heat-flux' || layer.id === 'latent-heat-flux' || layer.timeSupport === 'interval-flux-endpoint-profile') layer.timeSupport = 'valid-time';
    for (const [id, method] of Object.entries(methods)) methods[id] = snapshotFluxInputs(method);
  }
  return descriptorSchema.parse({
    layers: Object.fromEntries(layers.map(layer => [layer.id, layer])),
    methods,
    palettes: [...new Set(layers.flatMap(layer => layer.delivery === 'samples-only' || !layer.palette ? [] : [layer.palette]))].map(id => PALETTES[id]),
    attribution: product.attribution, coverageDescription: product.coverageDescription, bounds: [...product.bounds], maxSampleValues: MAX_SAMPLE_VALUES
  });
}

export function createWholeDomainDescriptors(product: ProductDefinition, options: DescriptorOptions = {}): z.infer<typeof descriptorSchema> {
  const base = createProductDescriptors(product, options);
  const msl = base.layers['usable-lift-msl'], agl = base.layers['usable-lift-agl'];
  if (!msl || !agl) throw new Error('Terrain refinement requires native MSL and AGL layers');
  const method = terrainColumnMethodForProduct(product);
  const fineLayers: Record<string, typeof msl> = {
    [msl.id]: { ...msl, verticalReference: 'MSL', methodId: method.id },
    [agl.id]: { ...agl, label: 'Usable lift depth (terrain AGL)', verticalReference: 'terrain-AGL', methodId: method.id }
  };
  const layers = product.layers.map(id => fineLayers[id] ?? base.layers[id]);
  return descriptorSchema.parse({ ...base,
    layers: Object.fromEntries(layers.map(layer => [layer.id, layer])),
    methods: Object.fromEntries(layers.map(layer => [layer.methodId, layer.methodId !== method.id ? base.methods[layer.methodId] : instantaneousFluxes(product) ? snapshotFluxInputs(method) : method]))
  });
}
