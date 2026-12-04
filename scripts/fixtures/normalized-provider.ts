import type { Grid } from '@av/contracts';
import type { IsobaricFrame, ModelLevelFrame } from '@av/forecast';
import type { ForecastProvider, NormalizedFrameTarget } from '../../apps/batch/src/provider.js';

/** Copies `frame`'s arrays into the caller's ring `target` and returns the frame on those buffers, as production providers do. */
export function fillTarget<T extends object>(frame: T, target?: NormalizedFrameTarget): T {
  const fill = (from: unknown, into: unknown): unknown => {
    if (ArrayBuffer.isView(into)) { (into as Float32Array).set(from as Float32Array); return into; }
    if (Array.isArray(into)) return (from as unknown[]).map((item, index) => fill(item, into[index]));
    const slots = into as Record<string, unknown>;
    return Object.fromEntries(Object.entries(from as object).map(([key, value]) => [key, slots[key] === undefined ? value : fill(value, slots[key])]));
  };
  return target ? fill(frame, target) as T : frame;
}

/** Deterministic SI values shared by native-grid integration tests and the offline preview. */
export function normalizedFixtureFrame(grid: Grid, activeIndices: Uint32Array, cycle: string, hour: number, intervalHours: number, target?: NormalizedFrameTarget): IsobaricFrame {
  const values = (value: number) => new Float32Array(activeIndices.length).fill(value);
  const missing = () => new Uint8Array(activeIndices.length);
  const validAt = (offset: number) => new Date(Date.parse(cycle) + offset * 3600000).toISOString();
  const window = { start: validAt(hour - intervalHours), end: validAt(hour) };
  return fillTarget({
    cycle, hour, validAt: validAt(hour), capturedAt: cycle, grid, activeIndices,
    terrainM: values(100), surfacePressurePa: values(100000), temp2mK: values(293.15), specificHumidity2mKgKg: values(0.008),
    sensibleHeatFluxWm2: values(250), latentHeatFluxWm2: values(100),
    precipitationMmPerHour: Float32Array.from(activeIndices, index => hour + (index % grid.width) * 0.25 + Math.floor(index / grid.width) * 0.5),
    pressureLevelsHpa: [950, 900, 850], hgtM: [values(600), values(1100), values(1600)], tempK: [values(286.15), values(282.15), values(281.15)],
    missing: { terrain: missing(), surfacePressure: missing(), temp2m: missing(), humidity2m: missing(), sensibleHeatFlux: missing(), latentHeatFlux: missing(), precipitation: missing(), hgt: [missing(), missing(), missing()], temp: [missing(), missing(), missing()] },
    intervals: { profileTime: validAt(hour), fluxWindow: window, precipitationWindow: window, fluxSourceWindow: window, precipitationSourceWindow: window, usedCompanion: false },
    receipt: { fixture: true, kind: 'analytic-normalized-column', source: 'No upstream model; infrastructure test only' }
  }, target);
}

/** Replaces isobaric levels with constant pressure fields of the same values. */
export function modelLevelFrame({ pressureLevelsHpa, ...frame }: IsobaricFrame): ModelLevelFrame {
  const cells = frame.activeIndices.length;
  return { ...frame, pressurePa: pressureLevelsHpa.map(hpa => new Float32Array(cells).fill(hpa * 100)),
    missing: { ...frame.missing, pressure: pressureLevelsHpa.map(() => new Uint8Array(cells)) } };
}

interface SyntheticProviderOptions {
  id?: string; provider?: string; cycle?: string; intervalHours?: number; modelLevels?: boolean;
  /** Edits the isobaric frame before conversion and target fill. */
  edit?: (frame: IsobaricFrame, hour: number) => void;
  close?: () => Promise<void>;
}

/** Three-level synthetic provider over `normalizedFixtureFrame` that fills the caller's frame targets. */
export function syntheticProvider(grid: Grid, options: SyntheticProviderOptions = {}): ForecastProvider {
  const { intervalHours = 1, close = async () => {} } = options;
  return { id: options.id ?? 'fixture', provider: options.provider ?? 'Synthetic', maxLevels: 3, async open({ cycle: requested, activeIndices }) {
    const cycle = options.cycle ?? requested ?? '2026-06-21T00:00:00.000Z';
    return { cycle, stats: { fixture: true, networkRequests: 0 }, close, async acquire(hour, target) {
      const frame = normalizedFixtureFrame(grid, activeIndices, cycle, hour, intervalHours);
      options.edit?.(frame, hour);
      return fillTarget(options.modelLevels ? modelLevelFrame(frame) : frame, target);
    } };
  } };
}
