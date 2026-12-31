export type SkyCoverageCode = 'CLR' | 'FEW' | 'SCT' | 'BKN' | 'OVC';

export interface WindgramCloudLayerSummary {
  readonly kind: 'stratiform' | 'cumulus' | 'overdeveloped';
  readonly altitudeBand: 'low' | 'mid' | 'high';
  readonly baseM: number;
  readonly topM: number;
  readonly depthM: number;
  readonly coverageCode: SkyCoverageCode;
  readonly coverPercent: number;
  readonly maxRhPercent: number | null;
  readonly saturated: boolean;
  readonly topTempC?: number | null;
  readonly glaciated?: boolean;
}
