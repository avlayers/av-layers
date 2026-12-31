import type { ClientManifestV5, ExtraScalarField, PublishedIdentity } from '@av/contracts/manifest-client';
import type { LayerId } from '@av/contracts/layers';
import type { ProfileResponse } from '@av/contracts/point-products';
import type { ManifestV5, ModelPointer, sampleResponseV5Schema } from '@av/contracts/publication';

export type PaletteSummary = ManifestV5['descriptors']['palettes'][number];
export type SamplePayload = ReturnType<typeof sampleResponseV5Schema.parse>;
export type FrameSample = SamplePayload['frames'][number];
export type FrameSampleLayer = FrameSample['layers'][string];
export type PointFrame = FrameSample & Partial<Pick<ProfileResponse['frames'][number], 'profile' | 'derived'>>;

export interface PinnedBuild {
  manifest: ClientManifestV5;
  templates: Partial<Record<LayerId, string>>;
  expiresAtMs: number;
  extraScalars?: readonly ExtraScalarField[];
  publication?: PublishedIdentity;
  /** The pointer's retained builds when `latest` pinned this one, for `previousRun`; unset for a run opened by id. */
  retained?: ModelPointer['retained'];
  /** Build IDs displaced by contiguous trailing rollbacks to this build, when `latest` pinned it. */
  rolledBackFrom?: readonly string[];
  activation?: ModelPointer['activation'];
  /** True when the response that resolved this build was served from the device's offline store (`x-av-device`). */
  fromDevice?: boolean;
}

export interface GeoPoint {
  lat: number;
  lon: number;
}

export type PointHorizon = 'day' | 'forecast';

export interface PointTerrain {
  readonly elevationM: number | null;
  readonly status: 'valid' | 'unavailable' | 'outside-domain';
  readonly interpolated: boolean;
  readonly surfaceId: string;
  readonly surface: string | null;
  readonly verticalDatum: string | null;
}

/** A bounded cached view whose frames can gain scalar or profile data on later progress. */
export interface PointSeries {
  layers: readonly LayerId[];
  frames: readonly PointFrame[];
  siteTerrain?: PointTerrain | null;
}

/** One build and location. Later loads supersede pending work. The owner calls dispose() after the last use. */
export interface PointSeriesLoader {
  load(horizon: PointHorizon, signal?: AbortSignal, options?: {
    frameId?: string | null;
    /** Reads only these frame ids of the horizon. */
    only?: ReadonlySet<string>;
    /** Loading tracks outstanding routes, including profiles for frames with samples. */
    onProgress?(series: PointSeries, totalFrames: number, loading: boolean): void;
  }): Promise<PointSeries>;
  dispose(): void;
}
