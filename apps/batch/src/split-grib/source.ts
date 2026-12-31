import * as z from 'zod';
import { isConvergenceLayer, MAX_GRID_CELLS, regularLatLonGridSchema, rotatedLatLonGridSchema, sourceIntervalHours, type ModelDefinition } from '@av/contracts';
import { AUX_SURFACE_UNITS, AUX_LEVEL_UNITS } from '@av/forecast/inputs';
import { sourceWindowStart } from '../source.js';
import { DEFAULT_NATIVE_MAPPING_DISTANCE_M } from './native-grid.js';
import { assertSplitWeatherBindings, requiredAuxiliaryFields, selectConfiguredFields, type AuxiliaryRequirements } from '@av/forecast/direct-scalars';

const field = z.object({ field: z.string().min(1), kind: z.enum(['time-invariant', 'single-level', 'model-level', 'isobaric-level']),
  parameter: z.tuple([z.number().int(), z.number().int()]),
  surface: z.union([z.tuple([z.number().int()]), z.tuple([z.number().int(), z.number().nullable()]),
    z.tuple([z.number().int(), z.number().nullable(), z.number().int()]), z.tuple([z.number().int(), z.number().nullable(), z.number().int(), z.number().nullable()])]),
  statistic: z.number().int().optional(),
  sentinel: z.union([z.number().finite(), z.array(z.number().finite()).min(1).max(8)]).optional() }).strict();
const flux = field.extend({ scale: z.union([z.literal(1), z.literal(-1)]) });
const auxiliary = field.omit({ statistic: true }).extend({ unit: z.string().min(1), scale: z.number().finite().positive().default(1),
  /** Geometric w (m/s) read as omega on full levels, from the two half levels around each. */
  conversion: z.literal('geometric-w-to-omega').optional() });
const auxSurfaceSchema = z.partialRecord(z.enum(Object.keys(AUX_SURFACE_UNITS) as [keyof typeof AUX_SURFACE_UNITS, ...Array<keyof typeof AUX_SURFACE_UNITS>]),
  auxiliary.extend({ kind: z.literal('single-level'), statistic: z.literal(2).optional() }));
const auxLevelsSchema = z.partialRecord(z.enum(Object.keys(AUX_LEVEL_UNITS) as [keyof typeof AUX_LEVEL_UNITS, ...Array<keyof typeof AUX_LEVEL_UNITS>]),
  auxiliary.extend({ kind: z.enum(['model-level', 'isobaric-level', 'half-level']) }));
const upstreamSchema = z.object({ protocol: z.literal('split-grib2'), provider: z.string().min(1), centre: z.number().int().nonnegative(),
  urlTemplate: z.string().url().optional(),
  /** MeteoSwiss Open Data: objects are found by STAC search and read through pre-signed URLs, keyed on their stable paths. */
  stac: z.object({ endpoint: z.string().url().startsWith('https://'), collection: z.string().min(1),
    /** Stable object path prefixes; each resolved asset must sit under them. */
    objectBaseUrl: z.string().url().startsWith('https://').endsWith('/'), staticBaseUrl: z.string().url().startsWith('https://').endsWith('/'),
    /** Object names start `{objectPrefix}-{YYYYMMDDHHMM}-`. */
    objectPrefix: z.string().regex(/^[a-z0-9-]+$/),
    /** Collection assets holding the horizontal constants (coordinates, terrain) and the half-level heights. */
    horizontalConstants: z.string().min(1), verticalConstants: z.string().min(1),
    /** Full levels in a multi-level object; half-level objects hold one more. */
    levelCount: z.number().int().positive().max(256) }).strict().optional(),
  /** Hosts that serve the same objects at the same path, tried before `urlTemplate` for object reads and as fallback when discovery cannot reach the primary. */
  mirrorUrlTemplates: z.array(z.string().url().startsWith('https://')).min(1).max(4).optional(),
  /** Object reads in flight per frame; JPEG 2000 decodes stay capped by the decoder pool. */
  fetchConcurrency: z.number().int().min(1).max(32).optional(),
  modelLevels: z.array(z.number().int().positive()).min(1).max(256).optional(),
  pressureLevelsHpa: z.array(z.number().int().positive()).min(1).max(256).optional(),
  nativeGrid: z.object({ number: z.number().int().nonnegative().max(65535), uuid: z.string().regex(/^[a-f0-9]{32}$/),
    pointCount: z.number().int().positive().max(MAX_GRID_CELLS),
    /** Nearest-centre search radius; a mesh vertex lies about 0.58 triangle edges from the nearest centre (11.5 km on ICON's 20 km edges). */
    maxMappingDistanceM: z.number().int().min(1000).max(50_000).default(DEFAULT_NATIVE_MAPPING_DISTANCE_M),
    latitude: field.extend({ kind: z.literal('time-invariant') }), longitude: field.extend({ kind: z.literal('time-invariant') }) }).strict().optional(),
  discoveryLagHours: z.number().nonnegative(), discoveryCandidates: z.number().int().min(1).max(24),
  auxSurface: auxSurfaceSchema.optional(), auxLevels: auxLevelsSchema.optional(),
  /** Surface fields computed from the decoded columns when the source publishes none. */
  derivedSurface: z.object({ pblHeightM: z.literal('bulk-richardson') }).strict().optional(),
  fields: z.object({ staticTerrain: field, halfLevelHeight: field.optional(), height: field.extend({ kind: z.literal('isobaric-level') }).optional(),
    surfacePressure: field, temperature2m: field,
    /** 2 m dewpoint (K) read as specific humidity, with surface pressure. */
    specificHumidity2m: field.extend({ conversion: z.literal('dewpoint-to-specific-humidity').optional() }), sensibleHeatFlux: flux, latentHeatFlux: flux,
    temperature: field, pressure: field.optional(),
    precipitation: field.extend({ kind: z.literal('single-level'), statistic: z.literal(1) }).optional() }).strict()
}).strict();

/** What a field's values become before use, for its object receipts: a unit and scale, a conversion, or both. */
export interface SplitGribNormalization { readonly units?: string; readonly scale?: number; readonly conversion?: 'geometric-w-to-omega' | 'dewpoint-to-specific-humidity' }
function normalization({ unit, scale, conversion }: { field: string; unit?: string; scale?: number; conversion?: SplitGribNormalization['conversion'] }): SplitGribNormalization | undefined {
  if (unit === undefined && conversion === undefined) return undefined;
  return { ...unit !== undefined ? { units: unit, scale } : {}, ...conversion ? { conversion } : {} };
}

export function splitSource(model: ModelDefinition, requirements?: AuxiliaryRequirements) {
  const verticalCoordinate = model.capabilities.verticalCoordinate;
  const upstream = upstreamSchema.parse(model.upstream);
  // Templates hold {placeholders} only after the host, so URL parsing reads the real host and the path stays literal.
  const templateParts = (template: string) => {
    const authority = /^https:\/\/([^/]+)(\/.*)$/.exec(template);
    const url = authority ? new URL(`https://${authority[1]}/`) : undefined;
    return url && !url.username && !url.password && url.port === '' ? { host: url.hostname, path: authority![2]! } : undefined;
  };
  if ((upstream.urlTemplate === undefined) === (upstream.stac === undefined)) throw new Error('Split GRIB source requires exactly one of urlTemplate and stac');
  if (upstream.stac && (upstream.mirrorUrlTemplates || !upstream.nativeGrid || !upstream.modelLevels || Math.max(...upstream.modelLevels) > upstream.stac.levelCount)) {
    throw new Error('STAC Split GRIB input requires a native grid, model levels within levelCount, and no mirrors');
  }
  const primary = upstream.urlTemplate === undefined ? undefined : templateParts(upstream.urlTemplate);
  const mirrorHosts = new Set<string>();
  for (const mirror of upstream.mirrorUrlTemplates ?? []) {
    const parts = templateParts(mirror);
    if (!primary || !parts || parts.path !== primary.path || parts.host === primary.host || mirrorHosts.has(parts.host)) {
      throw new Error('Split GRIB mirror templates must be other https hosts with the primary template path');
    }
    mirrorHosts.add(parts.host);
  }
  if (upstream.nativeGrid && upstream.fetchConcurrency !== undefined && upstream.fetchConcurrency > 8) throw new Error('Native-grid Split GRIB fetch concurrency is at most 8');
  const grid = z.discriminatedUnion('kind', [regularLatLonGridSchema, rotatedLatLonGridSchema]).parse(model.grid);
  if (grid.kind === 'regular-latlon' && !upstream.nativeGrid) throw new Error('Regular Split GRIB output requires nativeGrid coordinates');
  if (grid.kind === 'rotated-latlon' && upstream.nativeGrid) throw new Error('Rotated Split GRIB output indexes the structured source grid directly');
  if (model.layers.includes('precip-rate') && !upstream.fields.precipitation) throw new Error('Split GRIB precipitation requires its accumulation descriptor');
  if (verticalCoordinate === 'model-levels') {
    if (!upstream.modelLevels || !upstream.fields.halfLevelHeight || !upstream.fields.pressure || upstream.pressureLevelsHpa || upstream.fields.height
        || upstream.fields.temperature.kind !== 'model-level' || upstream.fields.pressure.kind !== 'model-level') {
      throw new Error('Split GRIB model-level input requires modelLevels, halfLevelHeight and pressure');
    }
  } else if (verticalCoordinate === 'isobaric') {
    if (!upstream.pressureLevelsHpa || !upstream.fields.height || upstream.modelLevels || upstream.fields.halfLevelHeight || upstream.fields.pressure
        || upstream.fields.temperature.kind !== 'isobaric-level' || upstream.fields.height.kind !== 'isobaric-level') {
      throw new Error('Split GRIB isobaric input requires pressureLevelsHpa and height without model-level fields');
    }
  } else {
    throw new Error('Unsupported Split GRIB vertical coordinate');
  }
  const modelLevels = upstream.modelLevels ? [...new Set(upstream.modelLevels)].sort((a, b) => b - a) : [];
  const pressureLevelsHpa = upstream.pressureLevelsHpa ? [...new Set(upstream.pressureLevelsHpa)].sort((a, b) => b - a) : [];
  const levels = verticalCoordinate === 'isobaric' ? pressureLevelsHpa : modelLevels;
  if (levels.length !== model.capabilities.maxVerticalLevels) throw new Error('Selected model levels differ from the declared source budget');
  const halfLevels = modelLevels.length ? [...new Set(modelLevels.flatMap(level => [level, level + 1]))].sort((a, b) => a - b) : [];
  const expectedAuxLevelKind = verticalCoordinate === 'isobaric' ? 'isobaric-level' : 'model-level';
  for (const [configured, units] of [[upstream.auxSurface, AUX_SURFACE_UNITS], [upstream.auxLevels, AUX_LEVEL_UNITS]] as const) {
    for (const [name, spec] of Object.entries(configured ?? {})) {
      if (spec.unit !== units[name as keyof typeof units]) throw new Error(`Invalid auxiliary Split GRIB units ${name}`);
      if ('statistic' in spec && spec.statistic !== undefined && name !== 'gust10mMps') throw new Error('Split GRIB interval maximum is supported for wind gusts');
    }
  }
  for (const [name, spec] of Object.entries(upstream.auxLevels ?? {})) {
    // Half-level vertical velocity is the one field read between model levels: geometric w, averaged onto each full level as omega.
    const halfLevelW = spec.kind === 'half-level' && verticalCoordinate === 'model-levels' && name === 'omegaPaS' && spec.conversion !== undefined;
    if (spec.kind !== expectedAuxLevelKind && !halfLevelW) throw new Error(`Invalid auxiliary Split GRIB level kind ${spec.kind}`);
    if (spec.conversion !== undefined && !halfLevelW) throw new Error('Split GRIB w conversion is for half-level omega on model levels');
  }
  if (model.layers.some(isConvergenceLayer) && !(upstream.auxLevels?.omegaPaS && upstream.auxLevels.uWindMps && upstream.auxLevels.vWindMps)) throw new Error('Split GRIB convergence requires vertical motion and level winds (auxLevels.omegaPaS, uWindMps, vWindMps)');
  for (const [fields, u, v] of [[upstream.auxSurface, 'u10mMps', 'v10mMps'], [upstream.auxLevels, 'uWindMps', 'vWindMps']] as const) {
    if (Object.hasOwn(fields ?? {}, u) !== Object.hasOwn(fields ?? {}, v)) throw new Error('Auxiliary Split GRIB wind components must be configured together');
  }
  assertSplitWeatherBindings(model.modelId, upstream);
  const required = requiredAuxiliaryFields(model.layers, requirements);
  if (upstream.derivedSurface) {
    if (verticalCoordinate !== 'model-levels') throw new Error('Split GRIB derived boundary-layer height requires model levels');
    if (upstream.auxSurface?.pblHeightM) throw new Error('Split GRIB boundary-layer height is configured as both a source field and derived');
    const inputs = ['spfhKgKg', 'uWindMps', 'vWindMps'] as const;
    for (const id of inputs) if (upstream.auxLevels?.[id]?.kind !== 'model-level') throw new Error(`Split GRIB derived boundary-layer height requires model-level ${id}`);
    if (required.surface.includes('pblHeightM')) required.levels = [...new Set([...required.levels, ...inputs])];
    else upstream.derivedSurface = undefined;
  }
  upstream.auxSurface = selectConfiguredFields(upstream.auxSurface, required.surface);
  upstream.auxLevels = selectConfiguredFields(upstream.auxLevels, required.levels);
  const coreFields = Object.values(upstream.fields).filter(value => value !== undefined);
  const configuredFields = [...coreFields, ...Object.values(upstream.auxSurface ?? {}), ...Object.values(upstream.auxLevels ?? {}),
    ...(upstream.nativeGrid ? [upstream.nativeGrid.latitude, upstream.nativeGrid.longitude] : [])];
  if (new Set(configuredFields.map(spec => spec.field)).size !== configuredFields.length) throw new Error('Duplicate Split GRIB source field');
  const specs = Object.fromEntries(configuredFields.map(value => [value.field, { field: value.field, kind: value.kind,
    discipline: 0, parameterCategory: value.parameter[0], parameterNumber: value.parameter[1], templateNumber: 'statistic' in value && value.statistic !== undefined ? 8 : 0,
    firstFixedSurfaceType: value.surface[0], firstFixedSurfaceValue: value.surface[1] ?? null, secondFixedSurfaceType: value.surface[2] ?? 255,
    secondFixedSurfaceValue: value.surface.length === 4 ? value.surface[3] : undefined,
    normalization: normalization(value),
    statisticalProcessCode: 'statistic' in value ? value.statistic ?? null : null,
    sentinel: value.sentinel === undefined ? undefined : Array.isArray(value.sentinel) ? value.sentinel : [value.sentinel] }]));
  const fields = Object.fromEntries(Object.entries(upstream.fields).filter(([, spec]) => spec !== undefined).map(([role, spec]) => [role, spec!.field])) as {
    staticTerrain: string;
    halfLevelHeight?: string;
    height?: string;
    surfacePressure: string;
    temperature2m: string;
    specificHumidity2m: string;
    sensibleHeatFlux: string;
    latentHeatFlux: string;
    temperature: string;
    pressure?: string;
    precipitation?: string;
  };
  return { model, upstream, grid, modelLevels, halfLevels, pressureLevelsHpa, levels, specs, fields };
}
export type SplitSource = ReturnType<typeof splitSource>;
export const WINDOW_TOLERANCE_HOURS = 1e-6;
export const MAX_SPLIT_OBJECT_BYTES = 8 * 1024 * 1024;
/** Identifies systematic reads to upstream operators, as ECCC's usage policy asks. */
export const SPLIT_GRIB_USER_AGENT = 'av-layers-forecast (+https://github.com/avlayers/av-layers)';

/** Preceding step needed to difference a trailing statistical window at `hour`, or `null` at a window start. */
export function splitGribCompanionHour(source: SplitSource, hour: number): number | null {
  const previousHour = hour - sourceIntervalHours(source.model.forecast, hour);
  return previousHour > sourceWindowStart(source.model.forecast, hour) ? previousHour : null;
}

/** Fields whose trailing-window recovery also reads `splitGribCompanionHour`. */
export function splitGribCompanionFields(source: SplitSource): {
  readonly instantaneousFluxes: boolean;
  readonly precipitationField: string | undefined;
  readonly fields: readonly string[];
} {
  const instantaneousFluxes = source.specs[source.fields.sensibleHeatFlux]!.templateNumber === 0
    && source.specs[source.fields.latentHeatFlux]!.templateNumber === 0;
  const precipitationField = source.model.layers.includes('precip-rate') ? source.fields.precipitation : undefined;
  return {
    instantaneousFluxes,
    precipitationField,
    fields: [
      ...(instantaneousFluxes ? [] : [source.fields.sensibleHeatFlux, source.fields.latentHeatFlux]),
      ...(precipitationField ? [precipitationField] : [])
    ]
  };
}
