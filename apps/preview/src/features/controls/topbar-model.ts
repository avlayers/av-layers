import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { WIND_STYLE_LABELS, type WindStyle } from '../wind/wind-model';


export const WIND_ENCODING_OPTIONS: ReadonlyArray<{ readonly id: WindStyle; readonly label: string; readonly summary: string }> = [
  { id: 'trails', label: 'Trails', summary: WIND_STYLE_LABELS.trails },
  { id: 'barbs', label: 'Barbs', summary: WIND_STYLE_LABELS.barbs },
  { id: 'hybrid', label: 'Both', summary: WIND_STYLE_LABELS.hybrid }
];

export function modelApproxKm(modelId: string | null | undefined): number | null {
  if (!modelId) return null;
  const option = MODEL_OPTIONS.find(item => item.modelId === modelId);
  if (!option || !Number.isFinite(option.nominalDxMeters) || option.nominalDxMeters <= 0) return null;
  const step = option.nominalDxMeters < 5000 ? 500 : 1000;
  return Math.max(0.5, Math.round(option.nominalDxMeters / step) * (step / 1000));
}

export function formatModelResolutionKm(modelId: string | null | undefined): string | null {
  const km = modelApproxKm(modelId);
  return km !== null ? `${km} km` : null;
}

type ConfiguredModelId = (typeof MODEL_OPTIONS)[number]['modelId'];

const MODEL_REGION_SUBTITLES: Readonly<Record<ConfiguredModelId, string>> = {
  gfs: 'Global',
  'icon-eu': 'Europe',
  icon: 'New Zealand',
  rrfs: 'North America',
  'av-wrf': 'Caucasus',
  'wrf-va-1km': 'Northern Virginia',
  'wrf-nz-alps-1p5km': 'Southern Alps',
  hrdps: 'Canada and northern US'
};

export function modelRegionSubtitle(modelId: string | null | undefined): string | undefined {
  return modelId && modelId in MODEL_REGION_SUBTITLES ? MODEL_REGION_SUBTITLES[modelId as ConfiguredModelId] : undefined;
}

export function cleanModelDisplayLabel(label: string): string {
  return label
    .replace(/\s+\d+(?:\.\d+)?\s*km\b/i, '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .trim();
}


/** The model chip's colour: Auto's own, else the model family's. */
export function modelColour(model: string, auto: boolean): string {
  if (auto) return '#2b547e';
  if (model.startsWith('av-wrf') || model.startsWith('wrf-')) return '#1f7668';
  if (model.startsWith('icon')) return '#624d89';
  return model === 'rrfs' ? '#965e39' : '#245f86';
}
