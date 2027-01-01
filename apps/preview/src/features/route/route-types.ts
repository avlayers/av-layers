import type { XcPolarId, XcWindowMode } from '@av/contracts/layers';
import type { RouteWinds } from './route-winds';
import type { ApiClient, ForecastRequestHandle, ForecastRequestSpec } from '@av/client';
import type { Map } from 'maplibre-gl';
import type { MapChannel } from '../../channels/channel';
import type { PreviewContext } from '../../app/context';
import type { PreviewOps } from '../../app/display-ops';
import type { PreviewView } from '../../stores/app-store';
import type { SpeedMode, Turnpoint } from '@av/client/route/model';

/** What the planner needs from the app. */
export interface RouteHost {
  readonly map: Map;
  /** Where the strip renders. */
  readonly root: HTMLElement;
  readonly view: Pick<PreviewView, 'intent' | 'forecast'>;
  readonly api: Pick<ApiClient, 'routePack'> & Partial<Pick<ApiClient, 'latest' | 'run' | 'sample' | 'samples'>>;
  /** Optional forecast request scheduler for background route-estimate fetches. */
  readonly request?: (spec: ForecastRequestSpec) => ForecastRequestHandle;
  /** Wind at several heights along the route. */
  readonly winds: RouteWinds;
  /** The launch at a dropped point, or null. */
  snap(at: { lat: number; lon: number }, zoom: number): At | null;
  /** The known launch nearest `at` within `radiusM` metres (including catalog altitude when available). */
  launch?(at: { lat: number; lon: number }, radiusM: number): At | null;
  /** Public catalogue label at the exact coordinates of a decoded turnpoint. */
  launchName(at: Turnpoint): string | undefined;
  /** Resolves the IANA time zone for `(lat, lon)`, or null while the lookup chunk is still loading. */
  zoneAt?(lat: number, lon: number): { readonly timeZone: string; readonly fallback: boolean } | null;
  /** Resolves once `zoneAt` is ready to answer. */
  readonly zoneReady?: Promise<void>;
  hint(text: string): void;
  /** A fresh route for the map in view: from the launch nearest its middle where one is in view. */
  fresh(): Turnpoint[];
  /** The route changed: the URL follows. `edited` when the pilot changed this route; false when Clear or a recent route replaced it. */
  changed(edited?: boolean): void;
  /** ✕ closed the planner. */
  closed(): void;
  /** Moves the app to frame `id` (the route's start hour). */
  selectFrame(id: string): void;
  /** Opens the point card at `at`. */
  openPoint(at: { lat: number; lon: number }): void;
  /** Inspect the selected leg, keeping the original endpoint coordinates. */
  openGlide?(from: Turnpoint, to: Turnpoint): void;
  /** Closes the point card, if one is open. */
  closePoint(): void;
  /** Routes closed lately, newest first, without the one open. */
  recent(): RecentRoute[];
  /** Keeps or drops the route's offline pack. */
  setOffline?(on: boolean): void;
  /** Retries offline downloads that stopped short. */
  retryOffline?(): void;
  /** The map jumped to frame a route starting at `at`. */
  jumped?(at: { lat: number; lon: number }): void;
  /** A route Undo restores the active wing while keeping the pilot's saved preference. */
  setXc(patch: { readonly xcPolar: XcPolarId } | { readonly xcStart: XcWindowMode }, source?: 'undo'): void;
  /** Canonical share URL for the open route (`routeFit=1`, stamped `t=` and pinned `run=`). */
  shareUrl?(): string;
  /** Invokes the system share sheet (or clipboard fallback) for the open route. */
  share?(summary?: { readonly startName?: string; readonly distance?: string }): void;
}

export interface RouteBriefing {
  /** Map time from a restored link; it may be an arrival along the route. */
  readonly validTime?: string | null;
  /** Pinned build id from a restored link (`run=`), scoping URL-restored leg schedules. */
  readonly run?: string | null;
  readonly routeControlled?: boolean;
  readonly routeAt?: string | null;
  readonly routeSpeed?: number | null;
  readonly routeSpeedMode?: SpeedMode | null;
  /** Per-leg achieved ground speeds (km/h) for multi-leg ground-schedule routes (`routeLegs=`). */
  readonly routeLegSpeeds?: readonly number[] | null;
  /** Stationary thermal climb-out time (s) over launch (`routeDwell=`). */
  readonly routeLaunchDwellS?: number | null;
  /** Build id associated with the applied XC route schedule, so run switches evaluate under the new run. */
  readonly routeScheduleBuildId?: string | null;
}

export interface RoutePlanner extends MapChannel {
  briefing(): RouteBriefing;
  restoreBriefing(briefing: RouteBriefing): void;
  readonly points: () => readonly Turnpoint[];
  /** Appends a turnpoint (the point card's Route). */
  add(point: Turnpoint): void;
  /** Replaces the route from a link or Back: clears undo and leaves the URL to the caller. */
  replace(points: readonly Turnpoint[]): void;
  /** An edit one Undo takes back. */
  edit(points: readonly Turnpoint[]): void;
  /** Escape: cancels a drag or stroke, then clears the selection; false when neither applied. */
  escape(): boolean;
  /** Ctrl+Z (Cmd+Z) undoes; Delete or Backspace removes the selected turnpoint. False when the key is not the planner's. */
  key(event: KeyboardEvent): boolean;
}

type At = { readonly lat: number; readonly lon: number; readonly name?: string; readonly altitude?: number };

/** The route in the startup bundle: the Route button, **X**, the point card, links and Back reach the planner through it. */
export interface RouteWiring {
  /** Opens the planner (the saved route, or a default line), or closes it. */
  toggle(): void;
  /** The point card's Route: starts a route at `at`, or appends `at` to the one in sight. `adds`: to the open or set-aside route wherever it is. */
  fromPoint(at: At, adds?: boolean): void;
  /** Clear location data: drops the recent routes and, with no route open or set aside, the route the Route button would reopen. */
  forget(): boolean;
  /** Escape: cancels a drag or stroke, then clears the selected turnpoint; false when neither applied. */
  escape(): boolean;
  /** The open planner's undo and delete keys (`RoutePlanner.key`); false while closed. */
  key(event: KeyboardEvent): boolean;
  /** The open route's `route=` value, or null. */
  encoded(): string | null;
  briefing(): RouteBriefing;
  /** Retain edits while releasing the map and strip. A pushed view gets a single-use return action. */
  suspend(push?: boolean): (() => void) | undefined;
  /** Opens a route or closes on null. A handoff pushes history only while its source still shows the same track. */
  restore(encoded: string | null, fit: boolean, briefing?: RouteBriefing, pushIfCurrent?: () => boolean): Promise<void> | void;
}

/** What the route session needs beyond the app context. */
export interface RouteSessionDeps {
  readonly root: HTMLElement;
  readonly hint: (text: string) => void;
  readonly snap: (at: { lat: number; lon: number }, zoom: number) => At | null;
  /** The known launch nearest `at` within `radiusM` metres: a fresh route starts there. */
  readonly launch: (at: { lat: number; lon: number }, radiusM: number) => At | null;
  readonly selectFrame: (id: string) => void;
  readonly openPoint: (at: { lat: number; lon: number }) => void;
  readonly openGlide?: RouteHost['openGlide'];
  readonly closePoint: () => void;
  /** Mirrors whether the planner is open, for the Route button. */
  readonly opened: (open: boolean) => void;
  /** Syncs the route's offline pack when Offline is toggled or the saved route changes. */
  readonly routeOffline?: (awake?: boolean) => void;
  /** Retries offline downloads that stopped short. */
  readonly retryPacks?: () => void;
  readonly jumped?: RouteHost['jumped'];
  readonly shareUrl?: RouteHost['shareUrl'];
  readonly share?: RouteHost['share'];
}

/** The planner chunk ([route-planner.tsx](route-planner.tsx)), loaded on first use. */
export interface RoutePlannerModule {
  /** The planner's session: opens and closes it, and keeps the URL and the saved route in step. */
  createRouteSession(ctx: PreviewContext, ops: Pick<PreviewOps, 'writeUrl'>, deps: RouteSessionDeps): RouteWiring;
}

/** A route closed lately: its turnpoints, the launch it starts on, and when it closed. */
export interface RecentRoute {
  readonly routeControlled?: boolean;
  readonly points: readonly Turnpoint[];
  readonly name: string | null;
  readonly savedMs: number | null;
}
