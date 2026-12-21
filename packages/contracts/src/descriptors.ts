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
/** Earlier star descriptors retained builds may carry, newest first. */
export const LEGACY_STARS = ['v18', 'v17', 'v16', 'v15', 'v14', 'v13', 'v12', 'v10', 'v9', 'v7'] as const;
export type LegacyStar = typeof LEGACY_STARS[number];
interface DescriptorOptions {
  /**
   * Earlier star ratings. `v18` made every gale or >= 44 km/h gust a hard hazard, checked near-terrain wind to `ridge + 500 m` plus the `1000 m` crest regardless of usable top, and propagated `wind-aloft` into no-lift neighbours, `v17` checked low-cloud decks up to `min(usableLiftTop, terrain + 1500 m)` without trimming cumulus bases near `surfaceLclM`, `v16` gated storm bolts on rain and omitted dry lightning, `v15` strided wide terrain-reference discs to at most 9 samples per axis, `v14` predates raw launch-gust convergence, boundary/input check bits, and decoupled low-cloud
   * corroboration, `v13` omitted the lower wind-band endpoint, `v12` carried no low-cloud check bit in the reason code,
   * `v10` dropped pressure-bounded low-cloud cover abruptly
   * below 820 hPa, `v9` discarded observed lower-band winds whenever a band
   * was incomplete, `v7` had no check bits, read an unknown wind band as
   * calm and gave a column without lift no wind hazard from the band its neighbours climb into.
   * Delete each with the API's legacy acceptance once those builds have expired.
   */
  readonly legacyStar?: LegacyStar;
  /** Earlier storm-level builds (`v1` emitted only 0, 2 or 3, without dry lightning level 1). */
  readonly legacyStormLevel?: 'v1';
}
// Each star generation undone, newest first: version 19's wind-aloft softening and bounded bands, version 18's cumulus-base LCL margin, version 17's dry lightning, version 15's gust taper/check bits/low-cloud deck, version 13's low-cloud check bit, version 12's night hazards and version 11's provider low-cloud band ramp, version 10's incomplete-band maxima, then version 9's valid-time sun and version 8's wind holes.
const V19_STAR_PARAMETERS = /^extremeAloftKmh$/;
const V18_STAR_WIND_HOLE_CAVEAT = 'A daylight cell without usable lift takes the wind-aloft hazard where its wind above the ridge clearance reaches the clear gale (the column gale once its low band has one) at or below the highest thermal or cloud top of wind-aloft rated cells within windHoleRadiusM; a profile gap leaves it as it is. An unknown wind band sets the wind-profile-missing check and the missing-data cap; bands with no depth read as calm.';
const V17_STAR_INCOMPLETE_BAND_CAVEAT = 'An incomplete wind band keeps observed in-column wind maxima while setting the wind-profile-missing check and cap; missing CAPE, gust or rain sets the hazard-input-missing check bit. Fixed-pressure low-cloud bands ramp out over lowCloudPressureRampHpa; corroborated low-cloud decks (or total cover with a multi-level saturated deck when low cover is unconfirmed) set the low-cloud check bit.';
const V16_STAR_NEIGHBOURHOOD_CAVEAT = 'Rain on grids up to 4.5 km is the max within rainRadiusM. Storm or showers dilate to stormDilationRadiusM and ring to stormRingRadiusM (capped at stormRingStars). A storm bolt is itself a storm. Launch-gust excess and convective allowance taper linearly from gust0X to gust2X on raw gust. Missing donors within stormDilationRadiusM set the boundary-incomplete bit.';
const V14_STAR_NEIGHBOURHOOD_CAVEAT = 'Rain on convection-resolving grids (spacing up to 4.5 km) is the maximum within rainRadiusM. A storm or showers hazard makes cells within stormDilationRadiusM a hazard and caps cells within stormRingRadiusM, and its adjacent cells, at stormRingStars. A cell with a storm bolt (storm-level method level 2 or 3) is itself a storm. The launch-gust convective allowance tapers out from gust0X to gust2X.';
const V14_STAR_INCOMPLETE_BAND_CAVEAT = 'An incomplete wind band (a profile gap or truncated top) keeps the strongest observed in-column wind across its valid levels and bracket endpoints for wind caps and hazards while still setting the wind-profile-missing check and missing-data cap. Fixed-pressure low-cloud bands ramp out linearly over lowCloudPressureRampHpa to the provider band top; unconfirmed low-band cover with a low saturated layer caps strong thermals at missingHazardDataStars; caps below that set the low-cloud check bit.';
const V12_STAR_INCOMPLETE_BAND_CAVEAT = 'An incomplete wind band (a profile gap or truncated top) keeps the strongest observed in-column wind across its valid levels and bracket endpoints for wind caps and hazards while still setting the wind-profile-missing check and missing-data cap. Fixed-pressure low-cloud bands ramp out linearly over lowCloudPressureRampHpa to the provider band top; unconfirmed low-band cover with a low saturated layer caps strong thermals at missingHazardDataStars.';
const V11_STAR_CAVEAT = 'Paraglider thermal stars from w* (climb) and usable height above model terrain raised, with relief, heightReferenceRidgeShare of the way to the terrain reference ridge, then the minimum of continuous caps for wind in three bands (low, near the terrain, clear of it to the usable top), launch gust, storms, spreading cloud, rain and low cloud. Storms, showers, steady rain and gales are a hazard (no-lift), evaluated in daylight only. Mixed-layer CAPE is scaled by mixedLayerCapeFactor.';
const V11_STAR_SUN_CAVEAT = 'Stars also need the sun above minimumSolarElevationDeg at valid time: after sunset inside a daylight flux interval a cell keeps its hazards and weather flags and is otherwise night.';
const V10_STAR_PARAMETERS = /^lowCloudPressureRampHpa$/;
const V10_STAR_INCOMPLETE_BAND_CAVEAT = 'An incomplete wind band (a profile gap or truncated top) keeps the strongest observed in-column wind across its valid levels and bracket endpoints for wind caps and hazards while still setting the wind-profile-missing check and missing-data cap.';
const V8_STAR_PARAMETERS = /^windHoleRadiusM$/;
const legacyStarMethodId = (id: string, generation: LegacyStar): string => id.replace(/-v\d+$/, `-${generation}`);
/** Today's star rating method descriptor rewritten as an earlier generation published it. */
function legacyStarMethod(raw: unknown, generation: LegacyStar): z.infer<typeof methodDescriptorSchema> {
  const current = methodDescriptorSchema.parse(raw);
  const v18 = { ...current, id: legacyStarMethodId(current.id, 'v18'),
    parameters: {
      ...Object.fromEntries(Object.entries(current.parameters).filter(([key]) => !V19_STAR_PARAMETERS.test(key))),
      lowWindHazardKmh: 45,
      gustHazardKmh: 44,
      windHoleRadiusM: 12000
    } as Record<string, number>,
    caveats: current.caveats.map((caveat, i) => i === 5 ? V18_STAR_WIND_HOLE_CAVEAT : caveat) };
  if (generation === 'v18') return v18;
  const v17 = { ...v18, id: legacyStarMethodId(current.id, 'v17'),
    caveats: v18.caveats.map((caveat, i) => i === v18.caveats.length - 1 ? V17_STAR_INCOMPLETE_BAND_CAVEAT : caveat) };
  if (generation === 'v17') return v17;
  const { lightningThreat: _lightningThreat, ...v16Inputs } = v17.inputs;
  const v16 = { ...v17, id: legacyStarMethodId(current.id, 'v16'),
    requiredInputs: v17.requiredInputs.filter(input => input !== 'lightningThreat'),
    inputs: v16Inputs,
    caveats: v17.caveats.map((caveat, i) => i === 4 ? V16_STAR_NEIGHBOURHOOD_CAVEAT : caveat) };
  if (generation === 'v16') return v16;
  const v15 = { ...v16, id: legacyStarMethodId(current.id, 'v15') };
  if (generation === 'v15') return v15;
  const { cloudTotalPct: _cloudTotalPct, ...v14Inputs } = v15.inputs;
  const v14 = { ...v15, id: legacyStarMethodId(current.id, 'v14'),
    requiredInputs: v15.requiredInputs.filter(input => input !== 'cloudTotalPct'),
    inputs: v14Inputs,
    caveats: v15.caveats.map((caveat, i) => i === 4 ? V14_STAR_NEIGHBOURHOOD_CAVEAT : i === v15.caveats.length - 1 ? V14_STAR_INCOMPLETE_BAND_CAVEAT : caveat) };
  if (generation === 'v14') return v14;
  if (generation === 'v13') return { ...v14, id: legacyStarMethodId(current.id, generation) };
  const v12 = { ...v14, id: legacyStarMethodId(current.id, 'v12'),
    caveats: [...v14.caveats.slice(0, -1), V12_STAR_INCOMPLETE_BAND_CAVEAT] };
  if (generation === 'v12') return v12;
  const preV12Caveats = v12.caveats.map((caveat, i) => i === 2 ? V11_STAR_CAVEAT : i === 6 ? V11_STAR_SUN_CAVEAT : caveat);
  const v10 = { ...v12, id: legacyStarMethodId(current.id, 'v10'),
    parameters: { ...Object.fromEntries(Object.entries(v12.parameters).filter(([key]) => !V10_STAR_PARAMETERS.test(key))), lowCloudMinimumSurfacePressureHpa: 820 } as Record<string, number>,
    caveats: [...preV12Caveats.slice(0, -1), V10_STAR_INCOMPLETE_BAND_CAVEAT] };
  if (generation === 'v10') return v10;
  const v9 = { ...v10, id: legacyStarMethodId(current.id, 'v9'), caveats: v10.caveats.slice(0, -1) };
  if (generation === 'v9') return v9;
  return { ...v9, id: legacyStarMethodId(current.id, 'v7'),
    parameters: Object.fromEntries(Object.entries(v9.parameters).filter(([key]) => !V8_STAR_PARAMETERS.test(key))) as Record<string, number>,
    caveats: v9.caveats.slice(0, -2) };
}
const V1_STORM_LEVEL_PARAMETERS = /^dry(?:LtngMinimum|CapeJkg)$/;
const V1_STORM_LEVEL_CAVEATS = [
  'Level 2 marks rain of at least rainMmPerHour (the maximum within rainRadiusM on grids spaced up to 4.5 km) with CAPE of at least parameterisedCapeJkg (resolvingCapeJkg on those grids) somewhere within capeRadiusM; level 3 adds model lightning of at least ltngMinimum within lightningRadiusM; otherwise 0. Evaluated at every hour.',
  'Uses most-unstable CAPE where the product lists it and the cell has it, otherwise the declared CAPE (mixed-layer CAPE times mixedLayerCapeFactor). Level 3 is written only where the product lists a lightning input; without one the level is at most 2. Missing rain is unavailable, and so is rain of at least rainMmPerHour with no CAPE within capeRadiusM; a cell missing CAPE or lightning drops out of its neighbours\' search.'
] as const;
function legacyStormLevelMethod(raw: unknown): z.infer<typeof methodDescriptorSchema> {
  const current = methodDescriptorSchema.parse(raw);
  return { ...current, id: 'native-storm-level-v1',
    parameters: Object.fromEntries(Object.entries(current.parameters).filter(([key]) => !V1_STORM_LEVEL_PARAMETERS.test(key))) as Record<string, number>,
    caveats: [...V1_STORM_LEVEL_CAVEATS] };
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
export function createProductDescriptors(product: ProductDefinition, options: DescriptorOptions = {}): z.infer<typeof descriptorSchema> {
  const layers = product.layers.map(id => {
    const definition = weatherFieldDefinition(product.modelId, id);
    return { ...LAYERS[id], methodId: methodForLayer(product, id).id, ...(definition ? { definition } : {}) };
  });
  const methods: Record<string, unknown> = Object.fromEntries(layers.map(layer => [layer.methodId, METHODS[layer.methodId as keyof typeof METHODS]]));
  const star = layers.find(layer => isStarRatingLayer(layer.id));
  if (star) methods[star.methodId] = stormLevelInputs(methods[star.methodId], product);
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
  if (storm) {
    methods[storm.methodId] = stormLevelInputs(methods[storm.methodId], product);
    if (options.legacyStormLevel === 'v1') {
      const current = storm.methodId, method = methods[current];
      storm.methodId = 'native-storm-level-v1';
      if (method) { delete methods[current]; methods[storm.methodId] = legacyStormLevelMethod(method); }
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
