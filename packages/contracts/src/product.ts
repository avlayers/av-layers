import * as z from './zod.ts';
import { gridSchema } from './grid-schema.js';
import { normalizeLon, prepareGridGeometry, type Grid } from './geometry.js';
import { MAX_NATIVE_ZOOM, MAX_SAMPLE_VALUES, MAX_FORECAST_SHARDS } from './format.js';
import { isConvergenceLayer, isStarRatingLayer, LAYER_IDS, type LayerId } from './layers.js';

const capabilitiesSchema = z.readonly(z.strictObject({
  verticalCoordinate: z.enum(['isobaric', 'model-levels']),
  maxVerticalLevels: z.number().check(z.int(), z.positive(), z.lte(256)),
  daylightFrames: z.enum(['all-hours', 'regional-daylight'])
}));
type ProductCapabilities = z.infer<typeof capabilitiesSchema>;
export type VerticalCoordinateKind = ProductCapabilities['verticalCoordinate'];

/** A deployment target: its own bucket, Worker and Pages project. */
export const environmentSchema = z.enum(['staging', 'production']);
export type Environment = z.infer<typeof environmentSchema>;

export const MAX_MODEL_WORKERS = 3;
const workerLimit = z.number().check(z.int(), z.gte(0), z.lte(MAX_MODEL_WORKERS));
const jobLimit = z.number().check(z.int(), z.positive(), z.lte(MAX_FORECAST_SHARDS));
const modelExecutionSchema = z.strictObject({
  shards: jobLimit, parallelism: jobLimit, workers: workerLimit
});
type ModelExecution = Readonly<z.infer<typeof modelExecutionSchema>>;
export const MODEL_CONFIG_PATH = 'packages/contracts/config/models.json';
export const parallelismSchema = z.readonly(z.strictObject({ jobs: jobLimit, workers: workerLimit }));

export interface ProductDefinition {
  /** Public catalog/URL identity, independent of the upstream family and domain. */
  readonly modelId: string;
  readonly id: string;
  /** Parent synoptic/mesoscale model providing lateral boundary forcing for a nested regional run. */
  readonly forcingModel?: string;
  readonly coverageDir: string;
  readonly source: { readonly modelFamily: string; readonly configurationId: string; readonly domainId: string };
  readonly label: string;
  readonly attribution: string;
  readonly bounds: readonly [number, number, number, number];
  readonly coverageDescription: string;
  readonly freshness: { readonly maxCycleAgeHours: number; readonly minHorizonHours: number; readonly maxEarlyHours?: number };
  readonly grid: Grid;
  readonly coverageId: string;
  readonly maxNativeZoom: number;
  readonly supportHaloCells: number;
  readonly terrainSubdivisionFactor?: number;
  readonly frameHours: readonly number[];
  readonly mapEndHour?: number;
  /** Frames per workflow shard past `mapEndHour`; absent, every frame shares one even split over `execution.shards`. */
  readonly tailFramesPerShard?: number;
  readonly intervalChange?: { readonly fromHour: number; readonly hours: number };
  readonly intervalHours: number;
  readonly layers: readonly LayerId[];
  readonly capabilities: ProductCapabilities;
  readonly execution: ModelExecution;
}

interface ModelMonitoring {
  readonly environments: readonly Environment[];
  readonly maxCycleAgeHours: number;
  readonly minHorizonHours: number;
}

export interface ModelDefinition extends ProductDefinition {
  readonly nominalDxMeters: number;
  readonly expectedRunsPerDay: number;
  readonly monitoring: ModelMonitoring;
  readonly upstream: Readonly<Record<string, unknown>>;
  readonly forecast: { readonly hours: readonly number[]; readonly intervalHours: number; readonly intervalChange?: ProductDefinition['intervalChange']; readonly mapEndHour?: number;
    readonly tailFramesPerShard?: number; readonly cycleHoursUtc: readonly number[]; readonly statisticsResetHours: number | null };
}

const windowSchema = z.pipe(z.strictObject({
  hourlyThrough: z.number().check(z.int(), z.positive(), z.lte(MAX_SAMPLE_VALUES)),
  endHour: z.number().check(z.int(), z.positive()), tailStepHours: z.number().check(z.int(), z.positive()),
  minHorizonHours: z.number().check(z.int(), z.nonnegative()),
  framesPerShard: z.number().check(z.int(), z.positive(), z.lte(MAX_SAMPLE_VALUES)),
  /** Last map frame; later frames carry native samples and profiles only. Defaults to the last frame. */
  mapEndHour: z.optional(z.number().check(z.int(), z.positive())),
  tailFramesPerShard: z.optional(z.number().check(z.int(), z.positive(), z.lte(MAX_SAMPLE_VALUES)))
}), z.transform((window, ctx) => {
  if (window.endHour < window.hourlyThrough) {
    ctx.issues.push({ code: 'custom', input: window, message: 'Forecast window ends before its hourly prefix' });
    return z.NEVER;
  }
  const tailCount = Math.floor((window.endHour - window.hourlyThrough) / window.tailStepHours);
  const frameCount = window.hourlyThrough + tailCount;
  const mapEndHour = window.mapEndHour ?? window.hourlyThrough + tailCount * window.tailStepHours;
  if (frameCount > MAX_SAMPLE_VALUES || window.minHorizonHours >= mapEndHour) {
    ctx.issues.push({ code: 'custom', input: window, message: 'Forecast window exceeds the frame budget or lacks its useful horizon' });
    return z.NEVER;
  }
  const hours = Array.from({ length: frameCount }, (_, index) => index < window.hourlyThrough
    ? index + 1 : window.hourlyThrough + (index - window.hourlyThrough + 1) * window.tailStepHours);
  if (mapEndHour < window.hourlyThrough || !hours.includes(mapEndHour)) {
    ctx.issues.push({ code: 'custom', input: window, message: 'Forecast window map end must be a frame hour at or after the hourly prefix' });
    return z.NEVER;
  }
  if (window.tailFramesPerShard !== undefined && window.mapEndHour === undefined) {
    ctx.issues.push({ code: 'custom', input: window, message: 'Forecast window tail shards require mapEndHour' });
    return z.NEVER;
  }
  // Without tail shards every frame shares one even split, so the count describes the partition forecastShardGroups makes.
  const mapFrames = hours.findIndex(hour => hour > mapEndHour), map = mapFrames < 0 ? frameCount : mapFrames;
  const shards = window.tailFramesPerShard === undefined ? Math.ceil(frameCount / window.framesPerShard)
    : Math.ceil(map / window.framesPerShard) + Math.ceil((frameCount - map) / window.tailFramesPerShard);
  return { hours, mapEndHour, minHorizonHours: window.minHorizonHours, shards,
    ...(window.tailFramesPerShard === undefined ? {} : { tailFramesPerShard: window.tailFramesPerShard }) };
}));

const windowInputSchema = z.looseObject({
  forecast: z.looseObject({ window: z.optional(windowSchema) }),
  execution: z.looseObject({}),
  freshness: z.looseObject({})
});

function resolveWindow(raw: unknown): unknown {
  const model = windowInputSchema.parse(raw);
  const { window, ...forecast } = model.forecast;
  if (!window) return model;
  if ('hours' in forecast || 'mapEndHour' in forecast || 'tailFramesPerShard' in forecast || 'shards' in model.execution || 'minHorizonHours' in model.freshness) {
    throw new Error('Forecast window owns configured hours, mapEndHour, tailFramesPerShard, shards and minHorizonHours');
  }
  const tail = window.tailFramesPerShard === undefined ? {} : { tailFramesPerShard: window.tailFramesPerShard };
  return { ...model, forecast: { ...forecast, hours: window.hours, mapEndHour: window.mapEndHour, ...tail },
    execution: { ...model.execution, shards: window.shards }, freshness: { ...model.freshness, minHorizonHours: window.minHorizonHours } };
}

// The shared portion of source JSON. Adapter-specific upstream settings stay in
// that adapter; adding a model never extends a union of existing config types.
const identifier = z.string().check(z.regex(/^[a-z][a-z0-9-]{0,63}$/));
const productConfigSchema = z.strictObject({
  modelId: identifier.check(z.refine(id => id !== 'all', 'Model ID is reserved for workflow selection')), id: identifier,
  forcingModel: z.optional(identifier),
  coverageDir: z.string().check(z.regex(/^coverage(?:\/[a-z0-9-]+)*$/)),
  source: z.strictObject({ modelFamily: identifier, configurationId: identifier, domainId: identifier }),
  label: z.string().check(z.minLength(1)), attribution: z.string().check(z.minLength(1)),
  layers: z.readonly(z.array(z.enum(LAYER_IDS)).check(
    z.minLength(1),
    z.maxLength(LAYER_IDS.length),
    z.refine(layers => new Set(layers).size === layers.length, 'Product requires unique scalar layers'),
    z.refine(layers => layers.includes('precip-rate') || !layers.some(layer => isConvergenceLayer(layer) || isStarRatingLayer(layer)), 'Convergence and star rating read rain, so the product requires precip-rate'),
    z.refine(layers => !layers.includes('surface-lcl-msl') || layers.some(isStarRatingLayer), 'The Cloud base hilltop bit reads the star rating\'s ridge, so surface-lcl-msl requires star rating'),
    z.refine(layers => !layers.includes('storm-level') || layers.some(isStarRatingLayer), 'The storm level comes from the star rating\'s rain pass, so storm-level requires star rating')
  )),
  capabilities: capabilitiesSchema,
  execution: z.extend(modelExecutionSchema, {
    zoom: z.number().check(z.int(), z.gte(0), z.lte(MAX_NATIVE_ZOOM)), workers: z.optional(workerLimit) }),
  grid: z.readonly(gridSchema),
  forecast: z.strictObject({
    hours: z.readonly(z.array(z.number().check(z.int(), z.positive())).check(
      z.minLength(1),
      z.maxLength(MAX_SAMPLE_VALUES),
      z.refine(hours => hours.every((hour, i) => i === 0 || hour > hours[i - 1]), 'Product requires strictly ascending frame hours')
    )),
    intervalHours: z.number().check(z.positive()),
    intervalChange: z.optional(z.strictObject({ fromHour: z.number().check(z.int(), z.positive()), hours: z.number().check(z.int(), z.positive()) })),
    mapEndHour: z.optional(z.number().check(z.int(), z.positive())),
    tailFramesPerShard: z.optional(z.number().check(z.int(), z.positive(), z.lte(MAX_SAMPLE_VALUES))),
    cycleHoursUtc: z.readonly(z.array(z.number().check(z.int(), z.gte(0), z.lte(23))).check(z.minLength(1), z.refine(hours => new Set(hours).size === hours.length))),
    statisticsResetHours: z.nullable(z.number().check(z.positive())),
    expectedRunsPerDay: z.number().check(z.int(), z.positive(), z.lte(24))
  }).check(
    z.refine(forecast => forecast.intervalHours <= forecast.hours[0], 'Interval exceeds first forecast hour'),
    z.refine(forecast => forecast.mapEndHour === undefined || forecast.hours.some(hour => hour <= forecast.mapEndHour!), 'Map window requires a forecast prefix'),
    z.refine(forecast => forecast.tailFramesPerShard === undefined || forecast.mapEndHour !== undefined, 'Tail shards require mapEndHour'),
    z.refine(forecast => !forecast.intervalChange || forecast.intervalChange.hours <= forecast.intervalChange.fromHour, 'Source interval exceeds transition hour')
  ),
  // maxEarlyHours admits producers that publish before their cycle origin, such as a WRF run initialised from an earlier cycle.
  freshness: z.readonly(z.strictObject({ maxCycleAgeHours: z.number().check(z.positive()), minHorizonHours: z.number().check(z.nonnegative()), maxEarlyHours: z.optional(z.number().check(z.nonnegative(), z.lte(12))) })),
  monitoring: z.readonly(z.strictObject({
    environments: z.readonly(z.array(environmentSchema).check(z.refine(values => new Set(values).size === values.length, 'Monitoring environments must be unique'))),
    maxCycleAgeHours: z.number().check(z.positive()),
    minHorizonHours: z.number().check(z.nonnegative())
  })),
  terrainSubdivisionFactor: z.optional(z.number().check(z.int(), z.positive(), z.lte(64))),
  coverage: z.strictObject({
    id: identifier, description: z.string().check(z.minLength(1)),
    west: z.number().check(z.gte(-180), z.lte(180)), south: z.number().check(z.gte(-90), z.lte(90)),
    east: z.number().check(z.gte(-180), z.lte(180)), north: z.number().check(z.gte(-90), z.lte(90)),
    interpolationHaloCells: z.number().check(z.int(), z.nonnegative()),
    // Read only by scripts/masks/build_masks.py and build_fine_masks.py.
    seaBufferMeters: z.number().check(z.nonnegative()), excludedA3: z.array(z.string()),
    excludedContinents: z.optional(z.array(z.string())),
    // Countries exempt from excludedContinents; the mask builders check each code against Natural Earth.
    includedA3: z.optional(z.array(z.string().check(z.regex(/^[A-Z]{3}$/))).check(z.minLength(1))),
    probes: z.array(z.tuple([z.string(), z.number(), z.number(), z.boolean()]))
  }).check(
    z.refine(coverage => coverage.west < coverage.east && coverage.south < coverage.north, 'Invalid coverage bounds'),
    z.refine(({ includedA3, excludedA3, excludedContinents }) => !includedA3 || (!!excludedContinents?.length
      && new Set(includedA3).size === includedA3.length && includedA3.every(code => !excludedA3.includes(code))),
    'includedA3 requires excludedContinents and unique codes absent from excludedA3')
  ),
  upstream: z.readonly(z.record(z.string(), z.unknown()))
}).check(z.superRefine(({ forecast, execution }, ctx) => {
  if (forecast.tailFramesPerShard === undefined) return;
  const map = mapFrameCount({ frameHours: forecast.hours, mapEndHour: forecast.mapEndHour }), tail = forecast.hours.length - map;
  // forecastShardGroups gives the tail its own groups and needs at least one shard for the map prefix.
  if (!tail) ctx.addIssue({ code: 'custom', message: 'Tail shards require a frame after mapEndHour' });
  else if (execution.shards < Math.ceil(tail / forecast.tailFramesPerShard) + (map ? 1 : 0)) ctx.addIssue({ code: 'custom', message: 'Execution shards cannot hold the map prefix and tail shards' });
}));

/** Validate declarative product settings without importing any source adapter. */
export function defineProduct(raw: unknown, workers = 0): ModelDefinition {
  const config = productConfigSchema.parse(resolveWindow(raw));
  const { zoom, ...execution } = config.execution, { expectedRunsPerDay, ...forecast } = config.forecast;
  const bounds = Object.freeze([config.coverage.west, config.coverage.south, config.coverage.east, config.coverage.north] as const);
  return Object.freeze({
    modelId: config.modelId, id: config.id,
    ...(config.forcingModel ? { forcingModel: config.forcingModel } : {}),
    coverageDir: config.coverageDir, source: Object.freeze(config.source), label: config.label,
    attribution: config.attribution,
    bounds, nominalDxMeters: nominalGridSpacingMeters(config.grid, bounds),
    coverageDescription: config.coverage.description, freshness: config.freshness, monitoring: config.monitoring,
    grid: config.grid, coverageId: config.coverage.id,
    maxNativeZoom: zoom,
    supportHaloCells: config.coverage.interpolationHaloCells,
    ...(config.terrainSubdivisionFactor === undefined ? {} : { terrainSubdivisionFactor: config.terrainSubdivisionFactor }),
    frameHours: config.forecast.hours, intervalHours: config.forecast.intervalHours,
    ...(config.forecast.mapEndHour === undefined ? {} : { mapEndHour: config.forecast.mapEndHour }),
    ...(config.forecast.tailFramesPerShard === undefined ? {} : { tailFramesPerShard: config.forecast.tailFramesPerShard }),
    ...(config.forecast.intervalChange ? { intervalChange: config.forecast.intervalChange } : {}),
    layers: config.layers, capabilities: config.capabilities,
    execution: Object.freeze({ ...execution, workers: workerLimit.parse(execution.workers ?? workers) }),
    forecast, upstream: config.upstream, expectedRunsPerDay
  });
}

export function nominalGridSpacingMeters(grid: Grid, [west, south, east, north]: ProductDefinition['bounds']): number {
  const lon = normalizeLon((west + east + (west > east ? 360 : 0)) / 2);
  const metrics = prepareGridGeometry(grid).rotationAndMetrics((south + north) / 2, lon);
  if (!metrics) throw new RangeError('Cannot measure grid spacing at the coverage midpoint');
  return Math.max(1, Math.round(Math.max(metrics.metersPerColumn, metrics.metersPerRow)));
}

/** Source support is independent of the selected output schedule. */
export function sourceIntervalHours(product: Pick<ProductDefinition, 'intervalHours' | 'intervalChange'>, hour: number): number {
  return product.intervalChange && hour >= product.intervalChange.fromHour ? product.intervalChange.hours : product.intervalHours;
}

/**
 * Where `hours` stop being hourly: the last hourly hour and the step after it. Past it a model's frames are the less certain
 * outlook, on the map or not. Undefined for a schedule that never widens.
 */
export function hourlyTail(hours: readonly number[]): readonly [lastHourly: number, stepHours: number] | undefined {
  const i = hours.findIndex((hour, index) => index > 0 && hour - hours[index - 1]! > 1);
  return i > 0 ? [hours[i - 1]!, hours[i]! - hours[i - 1]!] : undefined;
}

/** The last hour of `product`'s hourly map: its map end, or the end of its hourly prefix (`hourlyTail`) where that comes first. */
export function hourlyMapEndHour(product: Pick<ProductDefinition, 'frameHours' | 'mapEndHour'>): number {
  return Math.min(product.mapEndHour ?? Math.max(...product.frameHours), hourlyTail(product.frameHours)?.[0] ?? Infinity);
}

/** Map rasters and fine samples use the selected forecast prefix. */
export function mapFrameCount(product: Pick<ProductDefinition, 'frameHours' | 'mapEndHour'>): number {
  const end = product.mapEndHour;
  if (end === undefined) return product.frameHours.length;
  const index = product.frameHours.findIndex(hour => hour > end);
  return index < 0 ? product.frameHours.length : index;
}
