import type { DisplayUnits } from '@av/client';
import type { SatelliteChoice, SatelliteTileMode } from '../features/map/basemap';
import type { PreviewIntent } from '../stores/app-store';
import type { MapTheme } from '../themes/registry';

/** Display state the map channels draw from: the matching fields of the preview intent. */
export type ChannelView = Omit<Pick<PreviewIntent,
  'theme' | 'opacity' | 'opacityChoices' | 'units' | 'peeking' | 'customLayer' | 'reference'
  | 'liftVisible' | 'cloudsVisible' | 'rainVisible' | 'isobarsVisible' | 'convergenceLinesVisible' | 'ascentOnly' | 'airspaceVisible'
  | 'windVisible' | 'windStyle' | 'windPaused'>, 'units'>
  & {
    readonly units: DisplayUnits;
    /** Raw preference theme for `opacityChoices` when Satellite overrides `theme` to `'slate'`. */
    readonly opacityTheme?: MapTheme;
    /** Unset means on. */
    readonly sitesVisible?: boolean;
    readonly satelliteVisible?: boolean;
    readonly satelliteActive?: boolean;
    readonly satelliteSeason?: SatelliteChoice;
    readonly satelliteMode?: SatelliteTileMode;
    /** True while a full-screen overlay (e.g. 3D Snowglobe) occludes the 2D map. */
    readonly occluded?: boolean;
  };

/**
 * A forecast layer group drawn on the map (Lift, sky weather, wind).
 * The app keeps one list of channels and forwards every display change,
 * and teardown to each, tearing down in reverse order;
 * data selection stays per channel.
 */
export interface MapChannel {
  /** Applies theme, opacity, visibility and units. Cheap when nothing changed. */
  update(view: ChannelView): void;
  /** Drops drawn data while keeping the channel attached to the map; `release` also frees retained memory. */
  clear(release?: boolean): void;
  destroy(): void;
}
