import type { LayerId, XcPolarId, XcShapeMode, XcWindowMode } from '@av/contracts/layers';
import type { ModelId } from '@av/contracts/publication';
import type { DisplayUnits, GeoPoint, PointHorizon } from '@av/client';
import type { PointPanelView, PointViewMode, WindgramTheme } from '@av/windgram';
import type { Site } from '../features/sites/site-catalog';
import type { SearchMarks, SiteResultGroup } from '../features/sites/site-search';
import type { WeatherChannelKey } from '../layers/channels';
import type { MapTheme } from '../themes/registry';
import type { SatelliteChoice } from '../features/map/basemap';
import type { AltitudeReference } from '../layers/registry';
import type { WindHeight, WindStyle } from '../features/wind/wind-model';
import type { PointActionId } from '../features/point/point-actions';
import type { ElsewhereLink } from '../features/point/elsewhere';

type WeatherChannel = WeatherChannelKey;

export interface PreviewCommands {
  /**
   * Shows `model`. A `temporary` pick (the GFS outlook view) adds no history entry and keeps the URL's model; any other
   * pick ends that view. Settles once the build commits and a held point has reopened on it.
   */
  selectModel(model: ModelId, temporary?: boolean): Promise<void>;
  /** Whether `model` draws any of the camera's view or the open point; picking one that doesn't takes the map to its region. */
  modelInView(model: ModelId): boolean;
  /** After a jump to `at`: a chosen regional model that does not cover it gives way to Auto. True when it did. */
  autoAfterJump(at: GeoPoint): boolean;
  /** Adopts the newer run the catalog advertises. */
  updateRun(): void;
  /** Opens the point forecast at the map center (the keyboard route to a point) and focuses it. */
  forecastAtCenter(): void;
  /** Opens the Windgram alone (Back closes the point) at `at`; resolves once its series settles. `opened` runs once the point is set. */
  openWindgramAt(at: GeoPoint, opened?: () => void): Promise<void>;
  selectReference(reference: AltitudeReference): void;
  selectLayer(layer: 'lift' | LayerId): void;
  /** Draws Ridge until the pilot selects another Field. */
  selectRidge(): void;
  setRidgeHatches(ridgeHatches: boolean): void;
  /** Draws XC distance until the pilot selects another Field. */
  selectXcDistance(): void;
  setXcShape(shape: XcShapeMode): void;
  setXcWindow(windowMode: XcWindowMode): void;
  setXcPolar(polar: XcPolarId): void;
  setXcHatches(xcHatches: boolean): void;
  /** Says briefly, on screen and to screen readers, why a control did nothing. */
  hint(text: string, tone?: 'info' | 'warn'): void;
  /** Shows the map-centre reticle as a pan does, so a wind height change reads there at once; a no-op while a point is open. */
  showReticle?(): void;
  revealPoint(): void;
  /** Copies the open point's coordinates as `lat, lon` decimal degrees, which other map apps paste. */
  copyPointCoords(): void;
  /** Shares the current view (system share sheet on phones, clipboard copy + toast elsewhere). */
  shareView?(): void;
  /** Links that open the open point's view on Windy, Meteoblue and Google Maps, or null without a point. */
  pointElsewhere(): { readonly Windy: ElsewhereLink; readonly Meteoblue: ElsewhereLink; readonly 'Google Maps': ElsewhereLink } | null;
  /** Back to the Field shown before this one. */
  selectPreviousField(): void;
  prepareLayer(layer: 'lift' | LayerId): void | (() => void);
  prepareWeatherChannel(channel: WeatherChannel): void;
  setTheme(theme: MapTheme): void;
  /** Chart theme for the Windgram and the route. Stored in the browser, not the link. */
  setWindgramTheme(theme: WindgramTheme): void;
  toggleWeatherLayer(channel: WeatherChannel): void;
  setPeeking(peeking: boolean): void;
  setAscentOnly(ascentOnly: boolean): void;
  setAirspace(airspace: boolean): void;
  /** Catalog launches on the map; stored in the browser, not the link. */
  setLaunches(launches: boolean): void;
  setSatellite(satellite: boolean): void;
  setSatelliteSeason?(season: SatelliteChoice): void;
  /** Convergence draws terrain flow and wave in; held for every Field. */
  setTerrainWave(terrainWave: boolean): void;
  setOpacity(value: number): void;
  beginOpacityGesture(): void;
  resetOpacityGesture(): void;
  setUnits(units: DisplayUnits): void;
  /** `live` is a drag in progress: the wind follows it, and the call without it that ends the drag saves the state and writes the URL. */
  setWind(state: { style: WindStyle; visible: boolean; paused: boolean; height: WindHeight }, live?: boolean): void;
  /** Resolves once the open point's series has loaded on `horizon`. */
  setPointHorizon(horizon: PointHorizon): Promise<void>;
  setPointViewMode?(mode: PointViewMode): void;
  /** Switches an already open chart, returning whether it accepted the selection. */
  selectPointPanel(view: PointPanelView): boolean;
  selectFrame(index: number, history: 'none' | 'push' | 'replace'): void;
  /** Selects the map's frame `id`; a frame off the map's timeline does nothing. */
  selectFrameId(id: string, history: 'none' | 'push' | 'replace'): void;
  locate(): void;
  /** Clears saved location fix, last camera view, and recent launches without touching offline packs. */
  clearLocationData(): void;
  zoomIn(): void;
  zoomOut(): void;
  /** Starts loading the world's launches for search; resolves when `findSites` may find more than before, false when they failed to load. */
  prepareSiteSearch(): Promise<boolean>;
  /** Results for `query` measured from the map centre; for an empty one the saved, recent and nearby launches, or with `from` those nearest it. */
  findSites(query: string, from?: GeoPoint): readonly SiteResultGroup[];
  /** The map's launch marks for the search results, or null without marks. */
  searchMarks(): SearchMarks | null;
  /** Answers with the pilot's position at once and again if a fresh fix moves it; null when unknown or denied. */
  locateForSearch(answer: (at: GeoPoint | null) => void): void;
  /** Moves the map to `site` and opens its forecast, or frames the map only for a broad place (`place: true`). */
  openSite(site: Site & { readonly place?: true }): void;
  /** Selects `at` in place without closing the open point or triggering a 2D search fly-to. */
  pickPoint?(at: GeoPoint, siteName?: string): void;
  /** Saves the open point, or drops it from saved places. */
  toggleSaved(): void;
  /** Renames the open saved point; empty restores its coordinate name. */
  renameSaved(name: string): void;
  /** Runs a point card action: the Windgram, or its Models view. */
  pointAction(id: PointActionId): void;
  glideFromHere?(): void;
  /** Opens or closes the route planner (X). */
  toggleRoute(): void;
  togglePacks(): void;
  /** Retries offline downloads that stopped short. */
  retryPacks(): void;
  /** Escape leaves one level, from full screen down to the map. */
  backPoint(): void;
  closePoint(): void;
  /** Returns from the Windgram panel to its point card. */
  collapsePoint(): void;
  /** Fills the screen with the open Windgram, or returns it to its card. */
  togglePointFull(): void;
  /** Opens or closes the day-wind ribbon for the active point. */
  togglePointWind?(open?: boolean): void;
  refreshPointDiagnostics(): void;
}
