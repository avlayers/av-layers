import * as z from './zod.ts';
import { LIFT_METHOD, LIFT_METHODS_BY_VERTICAL_COORDINATE, METHODS, NORMALIZED_INPUTS, terrainColumnMethodForProduct, nativeMethodForLayer } from './methods.js';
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
/** Earlier convergence and star descriptors retained builds may carry, newest first. */
export const LEGACY_CONVERGENCES = ['v2', 'v1', 'pre-upfit'] as const;
export const LEGACY_STARS = ['v12', 'v11', 'v10', 'v9', 'v8', 'v7', 'v6', 'v5', 'v3'] as const;
export type LegacyConvergence = typeof LEGACY_CONVERGENCES[number];
export type LegacyStar = typeof LEGACY_STARS[number];
interface DescriptorOptions {
  /**
   * An earlier convergence method as retained builds describe it: `v2` filtered every field at 6 km before removing
   * the explained parts, `v1` published the whole layer mean with a 10 m terrain estimate, and `pre-upfit` also used
   * a 2 km, 0.7-weight filter and withheld wind convergence.
   * Delete each with the API's legacy acceptance once those builds have expired.
   */
  readonly legacyConvergence?: LegacyConvergence;
  /**
   * An earlier star rating as retained builds describe it: `v12` carried no low-cloud check bit in the reason code,
   * `v11` skipped wind, rain and storm hazards on dark
   * intervals, `v10` dropped pressure-bounded low-cloud cover abruptly
   * below 820 hPa, `v9` discarded observed lower-band winds whenever a band
   * was incomplete, `v8` rated by the trailing flux interval's daylight
   * even after sunset, `v7` had no check bits, read an unknown wind band as
   * calm and gave a column without lift no wind hazard from the band its neighbours climb into, `v6` rated the
   * gust with a full convective allowance and a 1.5★ floor and did not read the storm bolt, `v5` (and v4, the
   * same content) rated height above model terrain, and `v3` (and v2) also judged wind through the climb, before the wind bands and terrain reference.
   * Delete each with the API's legacy acceptance once those builds have expired.
   */
  readonly legacyStar?: LegacyStar;
  /**
   * Earlier builds published `usable-lift-msl` and `usable-lift-agl` with raster `.pmtiles` archives
   * (omitting `delivery: 'samples-only'` on those two layers).
   * Delete once every retained raster build has expired (`pnpm release:matrix`, #478).
   */
  readonly legacyLiftDelivery?: boolean;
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
// Each star generation undone, newest first: version 13's low-cloud check bit, version 12's night hazards, version 11's provider low-cloud band ramp, version 10's incomplete-band maxima, version 9's valid-time sun, version 8's wind holes, version 7's bolt and gust, version 6's height reference, then version 4's wind bands.
const V12_STAR_INCOMPLETE_BAND_CAVEAT = 'An incomplete wind band (a profile gap or truncated top) keeps the strongest observed in-column wind across its valid levels and bracket endpoints for wind caps and hazards while still setting the wind-profile-missing check and missing-data cap. Fixed-pressure low-cloud bands ramp out linearly over lowCloudPressureRampHpa to the provider band top; unconfirmed low-band cover with a low saturated layer caps strong thermals at missingHazardDataStars.';
const V11_STAR_CAVEAT = 'Paraglider thermal stars from w* (climb) and usable height above model terrain raised, with relief, heightReferenceRidgeShare of the way to the terrain reference ridge, then the minimum of continuous caps for wind in three bands (low, near the terrain, clear of it to the usable top), launch gust, storms, spreading cloud, rain and low cloud. Storms, showers, steady rain and gales are a hazard (no-lift), evaluated in daylight only. Mixed-layer CAPE is scaled by mixedLayerCapeFactor.';
const V11_STAR_SUN_CAVEAT = 'Stars also need the sun above minimumSolarElevationDeg at valid time: after sunset inside a daylight flux interval a cell keeps its hazards and weather flags and is otherwise night.';
const V10_STAR_PARAMETERS = /^lowCloudPressureRampHpa$/;
const V10_STAR_INCOMPLETE_BAND_CAVEAT = 'An incomplete wind band (a profile gap or truncated top) keeps the strongest observed in-column wind across its valid levels and bracket endpoints for wind caps and hazards while still setting the wind-profile-missing check and missing-data cap.';
const V6_STAR_NEIGHBOURHOOD_CAVEAT = 'Rain on convection-resolving grids (spacing up to 4.5 km) is the maximum within rainRadiusM. A storm or showers hazard makes cells within stormDilationRadiusM a hazard and caps cells within stormRingRadiusM, and its adjacent cells, at stormRingStars.';
const V8_STAR_PARAMETERS = /^windHoleRadiusM$/;
const V7_STAR_PARAMETERS = /^gust3(X|Score)$/;
const V5_STAR_CAVEAT = 'Paraglider thermal stars from w* (climb) and usable height above model terrain, then the minimum of continuous caps for wind in three bands (low, near the terrain, clear of it to the usable top), launch gust, storms, spreading cloud, rain and low cloud. Storms, showers, steady rain and gales are a hazard (no-lift), evaluated in daylight only. Mixed-layer CAPE is scaled by mixedLayerCapeFactor.';
const V4_STAR_PARAMETERS = /^(clearGaleKmh|mountainClearGaleReductionKmh|ridgeClearanceM|ridgeClearFullM|windLeniency(Start|Ramp)Mps|terrainReference\w+|columnGaleKmh|(strongThermalFlat|lowWindLenient|climbWindLenient)\d+(X|Score))$/;
const V3_STAR_CAVEAT = 'Paraglider thermal stars from w* (climb) and usable height above model terrain, then the minimum of continuous caps for wind through the climb, launch gust, storms, spreading cloud, rain and low cloud. Storms, showers, steady rain and gales are a hazard (no-lift), evaluated in daylight only. Mixed-layer CAPE is scaled by mixedLayerCapeFactor.';
const legacyStarMethodId = (id: string, generation: LegacyStar): string => id.replace(/-v\d+$/, `-${generation}`);
/** Today's star rating method descriptor rewritten as an earlier generation published it. */
function legacyStarMethod(raw: unknown, generation: LegacyStar): z.infer<typeof methodDescriptorSchema> {
  const current = methodDescriptorSchema.parse(raw);
  const v12 = { ...current, id: legacyStarMethodId(current.id, 'v12'),
    caveats: [...current.caveats.slice(0, -1), V12_STAR_INCOMPLETE_BAND_CAVEAT] };
  if (generation === 'v12') return v12;
  const v11 = { ...v12, id: legacyStarMethodId(current.id, 'v11'),
    caveats: v12.caveats.map((caveat, i) => i === 2 ? V11_STAR_CAVEAT : i === 6 ? V11_STAR_SUN_CAVEAT : caveat) };
  if (generation === 'v11') return v11;
  const v10 = { ...v11, id: legacyStarMethodId(current.id, 'v10'),
    parameters: { ...Object.fromEntries(Object.entries(v11.parameters).filter(([key]) => !V10_STAR_PARAMETERS.test(key))), lowCloudMinimumSurfacePressureHpa: 820 } as Record<string, number>,
    caveats: [...v11.caveats.slice(0, -1), V10_STAR_INCOMPLETE_BAND_CAVEAT] };
  if (generation === 'v10') return v10;
  const v9 = { ...v10, id: legacyStarMethodId(current.id, 'v9'), caveats: v10.caveats.slice(0, -1) };
  if (generation === 'v9') return v9;
  const v8 = { ...v9, id: legacyStarMethodId(current.id, 'v8'), caveats: v9.caveats.slice(0, -1) };
  if (generation === 'v8') return v8;
  const method = { ...v8, id: legacyStarMethodId(current.id, 'v7'),
    parameters: Object.fromEntries(Object.entries(v8.parameters).filter(([key]) => !V8_STAR_PARAMETERS.test(key))) as Record<string, number>,
    caveats: v8.caveats.slice(0, -1) };
  if (generation === 'v7') return method;
  const v6 = { ...method, id: legacyStarMethodId(method.id, 'v6'),
    parameters: { ...Object.fromEntries(Object.entries(method.parameters).filter(([key]) => !V7_STAR_PARAMETERS.test(key))), gust2Score: 1.5 } as Record<string, number>,
    caveats: [...method.caveats.slice(0, -1), V6_STAR_NEIGHBOURHOOD_CAVEAT] };
  if (generation === 'v6') return v6;
  const { heightReferenceRidgeShare: _share, ...parameters } = v6.parameters;
  const v5 = { ...v6, id: legacyStarMethodId(method.id, 'v5'), parameters, caveats: v6.caveats.map((caveat, i) => i === 2 ? V5_STAR_CAVEAT : caveat) };
  if (generation === 'v5') return v5;
  return { ...v5, id: legacyStarMethodId(method.id, 'v3'),
    parameters: Object.fromEntries(Object.entries(v5.parameters).filter(([key]) => !V4_STAR_PARAMETERS.test(key))),
    caveats: [...v5.caveats.slice(0, 2), V3_STAR_CAVEAT, ...v5.caveats.slice(-1)] };
}
/** The storm level reads the product's most-unstable CAPE and model lightning where its source lists them; the stars' bolt reads the CAPE. */
const STORM_SOURCE_INPUTS = ['capeMostUnstableJkg', 'lightningThreat'] as const;
function stormLevelInputs(raw: unknown, product: ProductDefinition, inputs: readonly (typeof STORM_SOURCE_INPUTS)[number][] = STORM_SOURCE_INPUTS): unknown {
  const listed = z.object({ upstream: z.object({ auxSurface: z.record(z.string(), z.unknown()) }) }).safeParse(product).data?.upstream.auxSurface ?? {};
  const added = inputs.filter(id => Object.hasOwn(listed, id));
  if (!added.length) return raw;
  const method = methodDescriptorSchema.parse(raw);
  return { ...method, requiredInputs: [...method.requiredInputs, ...added], inputs: { ...method.inputs, ...Object.fromEntries(added.map(id => [id, NORMALIZED_INPUTS[id]])) } };
}
function layerSpec(id: LayerId, options: DescriptorOptions): LayerSpec {
  const quantity = options.legacyConvergence && options.legacyConvergence !== 'v2' && V1_CONVERGENCE_QUANTITIES[id];
  const base = quantity ? { ...LAYERS[id], quantity } : LAYERS[id];
  if (options.legacyLiftDelivery && (id === 'usable-lift-msl' || id === 'usable-lift-agl')) {
    const { delivery: _delivery, ...rest } = base;
    return rest;
  }
  return base;
}
export function createProductDescriptors(product: ProductDefinition, options: DescriptorOptions = {}): z.infer<typeof descriptorSchema> {
  const layers = product.layers.map(id => {
    const definition = weatherFieldDefinition(product.modelId, id);
    return { ...layerSpec(id, options), methodId: methodForLayer(product, id).id, ...(definition ? { definition } : {}) };
  });
  const methods: Record<string, unknown> = Object.fromEntries(layers.map(layer => [layer.methodId, METHODS[layer.methodId as keyof typeof METHODS]]));
  // Stars read most-unstable CAPE since version 7.
  if (!options.legacyStar || options.legacyStar === 'v12' || options.legacyStar === 'v11' || options.legacyStar === 'v10' || options.legacyStar === 'v9' || options.legacyStar === 'v8' || options.legacyStar === 'v7') {
    const star = layers.find(layer => isStarRatingLayer(layer.id));
    if (star) methods[star.methodId] = stormLevelInputs(methods[star.methodId], product, ['capeMostUnstableJkg']);
  }
  if (options.legacyStar) {
    for (const layer of layers) {
      if (!isStarRatingLayer(layer.id)) continue;
      const current = layer.methodId, method = methods[current];
      layer.methodId = legacyStarMethodId(current, options.legacyStar);
      if (method) { delete methods[current]; methods[layer.methodId] = legacyStarMethod(method, options.legacyStar); }
    }
  }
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
  if (options.legacyConvergence) {
    for (const layer of layers) {
      if (!isConvergenceLayer(layer.id)) continue;
      const current = layer.methodId, method = methods[current];
      layer.methodId = legacyConvergenceMethodId(current, options.legacyConvergence === 'v2' ? 2 : 1);
      if (method) { delete methods[current]; methods[layer.methodId] = legacyConvergenceMethod(method, options.legacyConvergence); }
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
    palettes: [...new Set(layers.flatMap(layer => layer.palette ? [layer.palette] : []))].map(id => PALETTES[id]),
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
