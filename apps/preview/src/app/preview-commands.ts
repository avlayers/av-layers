import type { LayerId } from '@av/contracts/layers';
import type { ModelId } from '@av/contracts/publication';
import type { PointHorizon, UnitSystem } from '@av/client';
import type { PointViewMode } from '@av/windgram';
import type { Site } from '../features/sites/site-catalog';
import type { SiteResultGroup } from '../features/sites/site-search';
import type { WeatherChannelKey } from '../layers/channels';
import type { MapTheme } from '../themes/registry';
import type { AltitudeReference } from '../layers/registry';
import type { WindHeight, WindStyle } from '../features/wind/wind-model';

type WeatherChannel = WeatherChannelKey;

export interface PreviewCommands {
  selectModel(model: ModelId): void;
  /** Adopts the newer run the catalog advertises. */
  updateRun(): void;
  /** Opens the point forecast at the map center (the keyboard route to a point) and focuses it. */
  forecastAtCenter(): void;
  selectReference(reference: AltitudeReference): void;
  selectLayer(layer: 'lift' | LayerId): void;
  prepareLayer(layer: 'lift' | LayerId): void;
  prepareWeatherChannel(channel: WeatherChannel): void;
  setTheme(theme: MapTheme): void;
  toggleWeatherLayer(channel: WeatherChannel): void;
  setPeeking(peeking: boolean): void;
  setAscentOnly(ascentOnly: boolean): void;
  setOpacity(value: number): void;
  beginOpacityGesture(): void;
  resetOpacityGesture(): void;
  setUnits(units: UnitSystem): void;
  setWind(state: { style: WindStyle; visible: boolean; paused: boolean; height: WindHeight }): void;
  setPointHorizon(horizon: PointHorizon): void;
  setPointViewMode?(mode: PointViewMode): void;
  selectFrame(index: number, history: 'none' | 'push' | 'replace'): void;
  locate(): void;
  /** Starts loading the world's launches for search; resolves when `findSites` may find more than before. */
  prepareSiteSearch(): Promise<void>;
  /** Launches matching `query`, or recent and nearby ones for an empty query, measured from the map centre. */
  findSites(query: string): readonly SiteResultGroup[];
  /** Moves the map to `site`, opens its forecast and remembers a named one as recent. */
  openSite(site: Site): void;
  closePoint(): void;
  refreshPointDiagnostics(): void;
}
