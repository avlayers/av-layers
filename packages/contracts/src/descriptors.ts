import z from 'zod';
import { LIFT_METHOD, LIFT_METHODS_BY_VERTICAL_COORDINATE, METHODS, terrainColumnMethodForProduct, nativeMethodForLayer } from './methods.js';
import { weatherFieldDefinition } from './field-definitions.js';
import { isConvergenceLayer, LAYERS, PALETTES, type LayerId, type LayerSpec } from './layers.js';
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
export interface DescriptorOptions {
  /**
   * Builds published before rain moved to map-data `fields` rendered `precip-rate` tiles with the `rain` palette.
   * Delete with the API's legacy acceptance once those builds have expired.
   */
  readonly legacyRainTiles?: boolean;
  /**
   * Builds published before the convergence upfit described the convergence method with a 2 km, 0.7-weight
   * filter and withheld wind convergence. Delete with the API's legacy acceptance once those builds have expired.
   */
  readonly legacyConvergence?: boolean;
}
const LEGACY_CONVERGENCE_CAVEAT = 'Hydrostatic w from omega, pressure-weighted over [lowerDepthFraction h, h] above ground with the 10 m terrain-following w at ground, h the 3x3 maximum model PBL depth; no-lift marks a shallow, dark-and-stable or showery 3x3. Each output is Gaussian-filtered (sigma = max(filterWidthCells cells, minimumFilterSigmaM)) over evaluated cells. Wind convergence is withheld.';
function legacyConvergenceMethod(raw: unknown): unknown {
  const method = methodDescriptorSchema.parse(raw);
  return { ...method, parameters: { ...method.parameters, minimumFilterSigmaM: 2000, minimumFilterWeight: 0.7 },
    caveats: [...method.caveats.slice(0, -1), LEGACY_CONVERGENCE_CAVEAT] };
}
function layerSpec(id: LayerId, options: DescriptorOptions): LayerSpec {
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
  const maximumGust = z.object({ upstream: z.object({ auxSurface: z.object({ gust10mMps: z.object({ statistic: z.literal(2) }) }) }) }).safeParse(product).success;
  const gust = layers.find(layer => layer.id === 'wind-gust-10m');
  if (maximumGust && gust) {
    gust.timeSupport = 'interval-maximum';
    const method = methodDescriptorSchema.parse(methods[gust.methodId]);
    methods[gust.methodId] = { ...method, inputs: { ...method.inputs, gust10mMps: { ...method.inputs.gust10mMps!, timeSupport: 'interval-maximum' } } };
  }
  if (options.legacyConvergence) {
    for (const layer of layers) if (isConvergenceLayer(layer.id)) methods[layer.methodId] = legacyConvergenceMethod(methods[layer.methodId]);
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
