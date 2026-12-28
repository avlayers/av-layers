import * as z from './zod.ts';

const definitionId = z.string().check(z.regex(/^[a-z0-9]+(?:-[a-z0-9]+)+-v[1-9][0-9]*$/));
const parameter = z.string().check(z.minLength(1), z.maxLength(64));
const level = z.string().check(z.minLength(1), z.maxLength(128));

const precipitationRateDefinition = z.strictObject({
  version: z.literal(1),
  id: definitionId,
  kind: z.literal('precipitation-rate'),
  waterEquivalent: z.literal('liquid'),
  statistic: z.literal('interval-mean'),
  sourceQuantity: z.enum(['accumulated-amount', 'window-rate']),
  normalization: z.enum(['trailing-window-recovery', 'producer-window-rate']),
  sourceParameter: parameter,
  sourceLevel: z.optional(level)
});

const cloudCoverDefinition = z.strictObject({
  version: z.literal(1),
  id: definitionId,
  kind: z.literal('cloud-cover'),
  layer: z.enum(['total-column', 'low', 'mid', 'high']),
  sourceParameter: parameter,
  sourceLevel: z.optional(level),
  instantaneous: z.literal(true),
  verticalExtent: z.optional(z.string().check(z.minLength(1), z.maxLength(80))),
  overlap: z.optional(z.string().check(z.minLength(1), z.maxLength(80))),
  algorithmId: z.optional(z.string().check(z.minLength(1), z.maxLength(80)))
});

const capeDefinition = z.strictObject({
  version: z.literal(1),
  id: definitionId,
  kind: z.literal('cape'),
  parcel: z.enum(['surface-based', 'mixed-layer', 'most-unstable']),
  sourceParameter: parameter,
  sourceLevel: z.optional(level),
  instantaneous: z.literal(true),
  producerDefinition: z.optional(z.string().check(z.minLength(1), z.maxLength(80)))
});

const visibilityDefinition = z.strictObject({
  version: z.literal(1),
  id: definitionId,
  kind: z.literal('visibility'),
  sourceParameter: parameter,
  sourceLevel: z.optional(level),
  instantaneous: z.literal(true),
  algorithmId: z.optional(z.string().check(z.minLength(1), z.maxLength(80)))
});

export const weatherFieldDefinitionSchema = z.discriminatedUnion('kind', [precipitationRateDefinition, cloudCoverDefinition, capeDefinition, visibilityDefinition]);
type WeatherFieldDefinition = z.infer<typeof weatherFieldDefinitionSchema>;

export const WEATHER_LAYER_IDS = ['precip-rate', 'cloud-cover-total', 'cloud-cover-low', 'cape-jkg', 'cloud-cover-mid', 'cloud-cover-high', 'visibility'] as const;
export type WeatherLayerId = (typeof WEATHER_LAYER_IDS)[number];

function define(definition: WeatherFieldDefinition): WeatherFieldDefinition {
  return Object.freeze(weatherFieldDefinitionSchema.parse(definition));
}

const gfs = {
  'precip-rate': define({
    version: 1, id: 'noaa-gfs-apcp-interval-mean-v1', kind: 'precipitation-rate', waterEquivalent: 'liquid',
    statistic: 'interval-mean', sourceQuantity: 'accumulated-amount', normalization: 'trailing-window-recovery',
    sourceParameter: 'APCP', sourceLevel: 'surface'
  }),
  'cloud-cover-total': define({
    version: 1, id: 'noaa-gfs-tcdc-total-v1', kind: 'cloud-cover', layer: 'total-column',
    sourceParameter: 'TCDC', sourceLevel: 'entire atmosphere', instantaneous: true
  }),
  'cloud-cover-low': define({
    version: 1, id: 'noaa-gfs-lcdc-low-v1', kind: 'cloud-cover', layer: 'low',
    sourceParameter: 'LCDC', sourceLevel: 'low cloud layer', instantaneous: true
  }),
  'cape-jkg': define({
    version: 1, id: 'noaa-gfs-surface-cape-v1', kind: 'cape', parcel: 'surface-based',
    sourceParameter: 'CAPE', sourceLevel: 'surface', instantaneous: true
  }),
  // NCEP UPP's instantaneous layer cover: the largest layer cloud fraction between 642 and 350 hPa (mid) and above 350 hPa (high).
  'cloud-cover-mid': define({
    version: 1, id: 'noaa-gfs-mcdc-mid-v1', kind: 'cloud-cover', layer: 'mid',
    sourceParameter: 'MCDC', sourceLevel: 'middle cloud layer', instantaneous: true, verticalExtent: '642 hPa to 350 hPa'
  }),
  'cloud-cover-high': define({
    version: 1, id: 'noaa-gfs-hcdc-high-v1', kind: 'cloud-cover', layer: 'high',
    sourceParameter: 'HCDC', sourceLevel: 'high cloud layer', instantaneous: true, verticalExtent: 'above 350 hPa'
  }),
  visibility: define({
    version: 1, id: 'noaa-gfs-vis-surface-v1', kind: 'visibility',
    sourceParameter: 'VIS', sourceLevel: 'surface', instantaneous: true, algorithmId: 'ncep-upp-surface-visibility'
  })
} as const satisfies Record<WeatherLayerId, WeatherFieldDefinition>;

const rrfs = {
  'precip-rate': define({
    version: 1, id: 'noaa-rrfs-apcp-preceding-hour-v1', kind: 'precipitation-rate', waterEquivalent: 'liquid',
    statistic: 'interval-mean', sourceQuantity: 'accumulated-amount', normalization: 'trailing-window-recovery',
    sourceParameter: 'APCP', sourceLevel: 'surface'
  }),
  'cloud-cover-total': define({
    version: 1, id: 'noaa-rrfs-tcdc-total-v1', kind: 'cloud-cover', layer: 'total-column',
    sourceParameter: 'TCDC', sourceLevel: 'entire atmosphere (considered as a single layer)', instantaneous: true
  }),
  'cloud-cover-low': define({
    version: 1, id: 'noaa-rrfs-lcdc-low-v1', kind: 'cloud-cover', layer: 'low',
    sourceParameter: 'LCDC', sourceLevel: 'low cloud layer', instantaneous: true
  }),
  'cape-jkg': define({
    version: 1, id: 'noaa-rrfs-surface-cape-v1', kind: 'cape', parcel: 'surface-based',
    sourceParameter: 'CAPE', sourceLevel: 'surface', instantaneous: true
  }),
  visibility: define({
    version: 1, id: 'noaa-rrfs-vis-surface-v1', kind: 'visibility',
    sourceParameter: 'VIS', sourceLevel: 'surface', instantaneous: true, algorithmId: 'ncep-upp-surface-visibility'
  })
} as const satisfies Partial<Record<WeatherLayerId, WeatherFieldDefinition>>;

/** ICON post-processing as DWD and MeteoSwiss both publish it; `source` prefixes the ids. */
const iconDefinitions = (source: `dwd-${'icon-eu' | 'icon'}` | `meteoswiss-${'icon-ch1' | 'icon-ch2'}`) => ({
  'precip-rate': define({
    version: 1, id: `${source}-tot-prec-interval-mean-v1`, kind: 'precipitation-rate', waterEquivalent: 'liquid',
    statistic: 'interval-mean', sourceQuantity: 'accumulated-amount', normalization: 'trailing-window-recovery',
    sourceParameter: 'TOT_PREC', sourceLevel: 'surface'
  }),
  'cloud-cover-total': define({
    version: 1, id: `${source}-clct-v1`, kind: 'cloud-cover', layer: 'total-column',
    sourceParameter: 'CLCT', sourceLevel: 'surface', instantaneous: true
  }),
  'cloud-cover-low': define({
    version: 1, id: `${source}-clcl-v1`, kind: 'cloud-cover', layer: 'low',
    sourceParameter: 'CLCL', sourceLevel: '800hPa-surface', instantaneous: true, verticalExtent: '800 hPa to surface'
  }),
  'cape-jkg': define({
    version: 1, id: `${source}-cape-ml-v1`, kind: 'cape', parcel: 'mixed-layer',
    sourceParameter: 'CAPE_ML', sourceLevel: 'mixed-layer', instantaneous: true
  }),
  'cloud-cover-mid': define({
    version: 1, id: `${source}-clcm-v1`, kind: 'cloud-cover', layer: 'mid',
    sourceParameter: 'CLCM', sourceLevel: '400hPa-800hPa', instantaneous: true, verticalExtent: '0.8 to 0.4 of surface pressure'
  }),
  'cloud-cover-high': define({
    version: 1, id: `${source}-clch-v1`, kind: 'cloud-cover', layer: 'high',
    sourceParameter: 'CLCH', sourceLevel: '0hPa-400hPa', instantaneous: true, verticalExtent: 'above 0.4 of surface pressure'
  })
}) as const satisfies Partial<Record<WeatherLayerId, WeatherFieldDefinition>>;

const wrf = {
  'precip-rate': define({
    version: 1, id: 'av-wrf-precip-mm-hr-window-rate-v1', kind: 'precipitation-rate', waterEquivalent: 'liquid',
    statistic: 'interval-mean', sourceQuantity: 'window-rate', normalization: 'producer-window-rate',
    sourceParameter: 'precip_mm_hr'
  }),
  'cloud-cover-total': define({
    version: 1, id: 'av-wrf-cloud-total-pct-v1', kind: 'cloud-cover', layer: 'total-column',
    sourceParameter: 'cloud_total_pct', instantaneous: true
  }),
  'cloud-cover-low': define({
    version: 1, id: 'av-wrf-ecmwf-sigma-ge-0p8-max-random-overlap-v1', kind: 'cloud-cover', layer: 'low',
    sourceParameter: 'cloud_low_pct', instantaneous: true,
    algorithmId: 'ecmwf-sigma-ge-0p8-max-random-overlap', overlap: 'ecmwf-sigma-ge-0p8-max-random-overlap'
  }),
  'cape-jkg': define({
    version: 1, id: 'av-wrf-afwa-mucape-max-theta-e-pressure-gt-500hpa-v1', kind: 'cape', parcel: 'most-unstable',
    sourceParameter: 'cape_jkg', instantaneous: true, producerDefinition: 'afwa-mucape-max-theta-e-pressure-gt-500hpa'
  }),
  visibility: define({
    version: 1, id: 'av-wrf-visibility-m-v1', kind: 'visibility',
    sourceParameter: 'visibility_m', instantaneous: true
  })
} as const satisfies Partial<Record<WeatherLayerId, WeatherFieldDefinition>>;

const hrdps = {
  'precip-rate': define({
    version: 1, id: 'eccc-hrdps-apcp-accum1h-v1', kind: 'precipitation-rate', waterEquivalent: 'liquid',
    statistic: 'interval-mean', sourceQuantity: 'accumulated-amount', normalization: 'trailing-window-recovery',
    sourceParameter: 'APCP-Accum1h_Sfc', sourceLevel: 'surface'
  }),
  'cloud-cover-total': define({
    version: 1, id: 'eccc-hrdps-tcdc-total-v1', kind: 'cloud-cover', layer: 'total-column',
    sourceParameter: 'TCDC_Sfc', sourceLevel: 'entire-atmosphere', instantaneous: true
  }),
  'cape-jkg': define({
    version: 1, id: 'eccc-hrdps-surface-cape-v1', kind: 'cape', parcel: 'surface-based',
    sourceParameter: 'CAPE_Sfc', sourceLevel: 'surface', instantaneous: true
  })
} as const satisfies Partial<Record<WeatherLayerId, WeatherFieldDefinition>>;

const definitions: Record<string, Partial<Record<WeatherLayerId, WeatherFieldDefinition>>> = {
  gfs, rrfs, 'icon-eu': iconDefinitions('dwd-icon-eu'), icon: iconDefinitions('dwd-icon'),
  'icon-ch1': iconDefinitions('meteoswiss-icon-ch1'), 'icon-ch2': iconDefinitions('meteoswiss-icon-ch2'), 'av-wrf': wrf, 'wrf-va-1km': wrf, 'wrf-nz-alps-1p5km': wrf, hrdps
};

export function weatherFieldDefinition(modelId: string, layerId: string): WeatherFieldDefinition | undefined {
  if (!WEATHER_LAYER_IDS.includes(layerId as WeatherLayerId)) return undefined;
  return definitions[modelId]?.[layerId as WeatherLayerId];
}
