import { AUTO_MODEL_ID, runCycle, type PinnedBuild } from '@av/client';
import { boundsOverlap, withinGeographicBounds, type GeographicBounds } from '@av/contracts/geometry';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import type { ModelId } from '@av/contracts/publication';
import { WIND_STYLE_LABELS, type WindStyle } from '../wind/wind-model';

export const WIND_ENCODING_OPTIONS: ReadonlyArray<{ readonly id: WindStyle; readonly label: string; readonly summary: string }> = [
  { id: 'trails', label: 'Trails', summary: WIND_STYLE_LABELS.trails },
  { id: 'barbs', label: 'Barbs', summary: WIND_STYLE_LABELS.barbs },
  { id: 'hybrid', label: 'Both', summary: WIND_STYLE_LABELS.hybrid }
];

function modelApproxKm(modelId: string | null | undefined): number | null {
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
  'icon-ch1': 'Alps',
  'icon-ch2': 'Alps',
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

/** A regional model's domain, which the camera fits to bring it into view; undefined for Auto and global models. */
export function regionBounds(model: ModelId): GeographicBounds | undefined {
  const bounds = MODEL_OPTIONS.find(option => option.modelId === model)?.bounds;
  return bounds && bounds[2] - bounds[0] < 360 ? bounds as GeographicBounds : undefined;
}

/** Whether `model` draws any of `view` or the open `point`; picking one that doesn't takes the map to its region. */
export function modelInView(model: ModelId, view: GeographicBounds, point?: { readonly lat: number; readonly lon: number } | null): boolean {
  const bounds = regionBounds(model);
  return !bounds || boundsOverlap(view, bounds) || (!!point && withinGeographicBounds(point.lat, point.lon, bounds));
}

/** The display name of `modelId`: its configured label, or the id itself. */
export function modelLabel(modelId: string): string {
  const option = MODEL_OPTIONS.find(item => item.modelId === modelId);
  return option?.label ?? modelId;
}

interface ModelChip {
  readonly name: string;
  /** Approximate grid spacing of the model in view, or null. */
  readonly km: string | null;
  /** Auto picks the model. */
  readonly auto: boolean;
}

/**
 * The top bar's model chip for the chosen `model` and the live build (`active`, null when none or expired).
 * `fixture` is the offline fixture's model, null when the app reads the API.
 */
export function modelChip(model: ModelId, active: PinnedBuild | null, fixture: ModelId | null): ModelChip {
  if (fixture) return { name: 'Synthetic fixture', km: null, auto: false };
  const auto = model === AUTO_MODEL_ID, shown = auto ? active?.manifest.model ?? null : model;
  return {
    name: !auto ? modelLabel(model) : active ? `Auto · ${modelLabel(active.manifest.model)}` : 'Auto',
    km: formatModelResolutionKm(shown),
    auto
  };
}

interface ModelChoice {
  readonly modelId: ModelId;
  readonly label: string;
  readonly subtitle?: string;
  readonly km: string | null;
  readonly auto?: true;
  readonly held?: true;
}

interface ModelRunInfo {
  /** Short status line: `Pinned run` / `Latest run`, with `· Late` past `lateAfterHours`. */
  readonly status: string;
  /** Forcing and build cycle hours when they differ, else the build cycle hour. */
  readonly cycles: string | null;
  /** Combined tooltip for the run-age line on the model chip. */
  readonly title: string;
}

function cycleHour(iso: string): string | null {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? `${new Date(ms).toISOString().slice(11, 13)}Z` : null;
}

/** Compact model and run label for full-screen charts, e.g. `ICON-EU · 06Z`. */
export function modelRunLabel(build: PinnedBuild | null): string | null {
  if (!build) return null;
  const name = modelLabel(build.manifest.model), z = cycleHour(runCycle(build.manifest));
  return z ? `${name} · ${z}` : name;
}

/** Tooltip and popover run metadata distinguishing pinned vs latest and forcing vs build cycle. */
export function modelRunInfo(build: PinnedBuild | null, pinned: boolean, late: boolean): ModelRunInfo | null {
  if (!build) return null;
  const status = `${pinned ? 'Pinned run' : 'Latest run'}${late ? ' · Late' : ''}`;
  const forcing = runCycle(build.manifest);
  const buildZ = cycleHour(build.manifest.cycle);
  const forcingZ = forcing !== build.manifest.cycle ? cycleHour(forcing) : null;
  const cycles = forcingZ && buildZ ? `Forcing ${forcingZ} · Build ${buildZ}` : buildZ ? `Build ${buildZ}` : null;
  return { status, cycles, title: cycles ? `${status} · ${cycles}` : status };
}

/** Models known to be held on this device: the pack store's live models plus the displayed build when served from device. */
export function deviceHeldModels(held: ReadonlySet<ModelId>, active: PinnedBuild | null): ReadonlySet<ModelId> {
  if (!active?.fromDevice || held.has(active.manifest.model)) return held;
  const next = new Set(held);
  next.add(active.manifest.model);
  return next;
}

/** The model picker's choices: Auto first, badged with the model it resolved to, then every configured model. */
export function modelChoices(chip: ModelChip, fixture: ModelId | null, held?: ReadonlySet<ModelId>): readonly ModelChoice[] {
  if (fixture) return [{ modelId: fixture, label: 'Synthetic fixture', km: null }];
  return [
    { modelId: AUTO_MODEL_ID as ModelId, label: 'Auto', subtitle: 'Finest grid', km: chip.auto && chip.km ? chip.km : 'Finest', auto: true, ...(held && held.size > 0 ? { held: true as const } : {}) },
    ...MODEL_OPTIONS.map(option => ({
      modelId: option.modelId, label: option.label, subtitle: modelRegionSubtitle(option.modelId), km: formatModelResolutionKm(option.modelId),
      ...(held?.has(option.modelId) ? { held: true as const } : {})
    }))
  ];
}
