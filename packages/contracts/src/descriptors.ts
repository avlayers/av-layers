import * as z from './zod.ts';
import { LIFT_METHOD, LIFT_METHODS_BY_VERTICAL_COORDINATE, METHODS, NORMALIZED_INPUTS, terrainColumnMethodForProduct, nativeMethodForLayer } from './methods.js';
import { weatherFieldDefinition } from './field-definitions.js';
import { isStarRatingLayer, LAYERS, PALETTES, type LayerId } from './layers.js';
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
const FLUX_INPUTS = ['sensibleHeatFluxWm2', 'latentHeatFluxWm2'];
const instantaneousField = z.looseObject({ statistic: z.optional(z.never()) });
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
/** Both the storm level and the stars' bolt read the product's most-unstable CAPE and model lightning where its source lists them. */
const STORM_SOURCE_INPUTS = ['capeMostUnstableJkg', 'lightningThreat'] as const;
function stormLevelInputs(raw: unknown, product: ProductDefinition, inputs: readonly (typeof STORM_SOURCE_INPUTS)[number][] = STORM_SOURCE_INPUTS): unknown {
  const listed = z.object({ upstream: z.object({ auxSurface: z.record(z.string(), z.unknown()) }) }).safeParse(product).data?.upstream.auxSurface ?? {};
  const added = inputs.filter(id => Object.hasOwn(listed, id));
  if (!added.length) return raw;
  const method = methodDescriptorSchema.parse(raw);
  return { ...method, requiredInputs: [...method.requiredInputs, ...added], inputs: { ...method.inputs, ...Object.fromEntries(added.map(id => [id, NORMALIZED_INPUTS[id]])) } };
}
export function createProductDescriptors(product: ProductDefinition): z.infer<typeof descriptorSchema> {
  const layers = product.layers.map(id => {
    const definition = weatherFieldDefinition(product.modelId, id);
    return { ...LAYERS[id], methodId: methodForLayer(product, id).id, ...(definition ? { definition } : {}) };
  });
  const methods: Record<string, unknown> = Object.fromEntries(layers.map(layer => [layer.methodId, METHODS[layer.methodId as keyof typeof METHODS]]));
  const star = layers.find(layer => isStarRatingLayer(layer.id));
  if (star) methods[star.methodId] = stormLevelInputs(methods[star.methodId], product);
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
  const storm = layers.find(layer => layer.id === 'storm-level');
  if (storm) methods[storm.methodId] = stormLevelInputs(methods[storm.methodId], product);
  if (instantaneousFluxes(product)) {
    // A snapshot flux paired with the valid-time profile is itself a valid-time product.
    for (const layer of layers) if (layer.id === 'sensible-heat-flux' || layer.id === 'latent-heat-flux' || layer.timeSupport === 'interval-flux-endpoint-profile') layer.timeSupport = 'valid-time';
    for (const [id, method] of Object.entries(methods)) methods[id] = snapshotFluxInputs(method);
  }
  return descriptorSchema.parse({
    layers: Object.fromEntries(layers.map(layer => [layer.id, layer])),
    methods,
    palettes: [...new Set(layers.flatMap(layer => layer.palette ? [layer.palette] : []))].map(id => PALETTES[id]),
    attribution: product.attribution, coverageDescription: product.coverageDescription, bounds: [...product.bounds], maxSampleValues: MAX_SAMPLE_VALUES
  });
}

export function createWholeDomainDescriptors(product: ProductDefinition): z.infer<typeof descriptorSchema> {
  const base = createProductDescriptors(product);
  const msl = base.layers['usable-lift-msl'], agl = base.layers['usable-lift-agl'];
  if (!msl || !agl) throw new Error('Terrain refinement requires native MSL and AGL layers');
  const method = terrainColumnMethodForProduct(product);
  const fineLayers: Record<string, typeof msl> = {
    [msl.id]: { ...msl, verticalReference: 'MSL', methodId: method.id },
    [agl.id]: { ...agl, label: 'Usable lift depth (terrain AGL)', verticalReference: 'terrain-AGL', methodId: method.id }
  };
  const layers = product.layers.map(id => fineLayers[id] ?? base.layers[id]!);
  return descriptorSchema.parse({ ...base,
    layers: Object.fromEntries(layers.map(layer => [layer.id, layer])),
    methods: Object.fromEntries(layers.map(layer => [layer.methodId, layer.methodId !== method.id ? base.methods[layer.methodId] : instantaneousFluxes(product) ? snapshotFluxInputs(method) : method]))
  });
}
