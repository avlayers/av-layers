import { HOUR_MS, MINUTE_MS } from '@av/contracts/time';
import { computed, effect, signal, type Signal } from '@preact/signals';
import { useEffect, useLayoutEffect, useMemo, useState } from 'preact/hooks';
import { render } from 'preact';
import { withinGeographicBounds, type GeographicBounds } from '@av/contracts/geometry';
import type { ModelId } from '@av/contracts/publication';
import { onPolicyChange, setSyncPolicy, syncPolicy } from './pack-policy';
import { offlineRoute, ROUTE_PACK, type PackPanelModule, type PackSessionDeps, type PackState, type PackStatus } from '../../app/pack-wiring';
import { apiBaseUrl } from '../../app/services';
import { browserPacks, type BrowserPacks } from './browser-packs';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import { Glyph } from '../../ui/glyphs';
import type { maplibregl } from '../map/map-controller';
import { modelLabel } from '../controls/topbar-model';
import { iosBrowserTab, keepNoted } from './ios-keep';
import { KeepNote } from './keep-note';
import { inventory, MAX_EXTRA_POINTS } from '@av/packs/inventory';
export { nearestHeld } from '@av/packs/inventory';
import { pointKey, type PackPoint, type RouteDays, keptUntil, packAsOf, packCoverage, packMap, packRetained, packWhole, selectHeldBuilds, servedBuilds, type Pack } from '@av/packs/store';
import { packRouteDays } from '@av/packs/route';
import { coverage, covers, uncovered } from '@av/packs/cover';
import { hasPacks } from './pack-flag';
import { followsSaved, type PackEstimate, type Packs, type PacksState, type SavedPlaces } from '@av/packs/session';
import { decodeRoute } from '@av/client/route/model';
import { autoDownload, canDetectWifi, online, type SyncPolicy } from '../../platform/network';
import './packs.css';
import { lonNear, METRES_PER_DEGREE } from '../map/mercator';

/** The longest side of a pack; past it the frame goes quiet and Download is off. */
const MAX_SIDE_KM = 250, KM_PER_DEGREE = METRES_PER_DEGREE / 1000;
/** How long the map rests before the frame's size is asked for. */
const ESTIMATE_DELAY_MS = 350;
const SOURCE = 'av-packs', LAYER = 'av-packs-outline', HELD = 'av-packs-held', SCRIM = 'av-packs-scrim';
/** How long a pressed delete waits for its second press. */
const ARMED_MS = 3_000;
/** The least an area may measure on screen, in pixels, and still carry its mark. */
const MARK_ROOM = 44;
/** Maximum delay for a single `setTimeout` call (32-bit signed integer limit). */
const MAX_TIMER_MS = 2_147_483_647;

/** Earliest upcoming `throughMs` (`past`) or `keptUntil` (expiry) boundary across `packs` after `now`, or null when none remain. */
function nextExpiry(packs: readonly Pack[], now: number): number | null {
  let next = Infinity;
  for (const pack of packs) {
    let maxHeldThrough = -Infinity;
    for (const build of pack.builds) {
      if (build.held) {
        if (build.throughMs > maxHeldThrough) maxHeldThrough = build.throughMs;
        const expireAt = keptUntil(build);
        if (expireAt > now && expireAt < next) next = expireAt;
      } else if (build.throughMs > now && build.throughMs < next) {
        next = build.throughMs;
      }
    }
    const pastAt = maxHeldThrough + 1;
    if (pastAt > now && pastAt < next) next = pastAt;
  }
  return Number.isFinite(next) ? next : null;
}

const megabytes = (bytes: number): string => bytes <= 0 ? '0 MB' : bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;

/** The frame's geographic box, or null when it is wider than a pack may be. */
export function frameBounds(map: maplibregl.Map, frame: HTMLElement): GeographicBounds | null {
  const box = frame.getBoundingClientRect(), origin = map.getContainer().getBoundingClientRect();
  const corners = ([[box.left, box.top], [box.right, box.top], [box.right, box.bottom], [box.left, box.bottom]] as const).map(([x, y]) => map.unproject([x - origin.left, y - origin.top]));
  const lons = corners.map(corner => corner.lng), lats = corners.map(corner => corner.lat);
  const west = Math.min(...lons), east = Math.max(...lons), south = Math.max(-85, Math.min(...lats)), north = Math.min(85, Math.max(...lats));
  const side = Math.max(north - south, (east - west) * Math.cos((south + north) / 2 * Math.PI / 180)) * KM_PER_DEGREE;
  return box.width < 1 || !(north > south) || !(side > 0) || side > MAX_SIDE_KM ? null : [lonNear(west, 0), south, lonNear(east, 0), north];
}

const outline = (packs: readonly Pack[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: packs.map(({ id, bounds: [west, south, east, north] }) => {
  const right = east < west ? east + 360 : east;
  return { type: 'Feature', properties: { id }, geometry: { type: 'LineString', coordinates: [[west, south], [right, south], [right, north], [west, north], [west, south]] } };
}) });

const boxes = (rects: readonly (readonly [number, number, number, number])[]): GeoJSON.FeatureCollection => ({
  type: 'FeatureCollection',
  features: rects.map(([west, south, east, north]) => (
    { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]] } }
  ))
});

/** What the whole packs cover, as boxes that do not overlap: areas downloaded over each other shade once. A refresh leaves the shade: it holds a stored run throughout. */
export const shade = (packs: readonly Pack[], now: number, served: ReadonlyMap<string, string> = servedBuilds(packs, now)): GeoJSON.FeatureCollection =>
  boxes(coverage(packs.filter(pack => packWhole(pack, AIRSPACE_TAG, now, served)).map(pack => pack.bounds)));
/** Boxes whose stored run the device draws: the served run, and a moved pack's previous box until the new area is filled. */
export const heldBoxes = (packs: readonly Pack[], now: number, model?: string | null, served: ReadonlyMap<string, string> = servedBuilds(packs, now)): readonly (readonly [number, number, number, number])[] =>
  packs.flatMap(pack => { const box = packCoverage(pack, served, now, model); return box ? [box] : []; });
/** The map outside held coverage: dimmed offline so the pilot sees where stored forecasts end. */
export const scrim = (packs: readonly Pack[], now: number, model?: string | null, served: ReadonlyMap<string, string> = servedBuilds(packs, now)): GeoJSON.FeatureCollection =>
  boxes(uncovered(heldBoxes(packs, now, model, served)));

const centre = ([west, south, east, north]: GeographicBounds): PackPoint => ({
  lat: (south + north) / 2, lon: lonNear((west + (east < west ? east + 360 : east)) / 2, 0)
});

const placeName = (bounds: GeographicBounds, launch: PackSessionDeps['launch']): string => {
  const { lat, lon } = centre(bounds);
  const name = launch({ lat, lon }, (bounds[3] - bounds[1]) * KM_PER_DEGREE * 500)?.name;
  return name ?? `${Math.abs(lat).toFixed(1)}°${lat < 0 ? 'S' : 'N'} ${Math.abs(lon).toFixed(1)}°${lon < 0 ? 'W' : 'E'}`;
};

const formatCycle = (cycle: string): string | null => {
  const hour = new Date(cycle).getUTCHours();
  return Number.isFinite(hour) ? `${String(hour).padStart(2, '0')}Z` : null;
};

/** `just now`, `12 min ago`, `3 h ago`, `2 d ago`. */
export function agoText(at: number, now: number): string {
  const minutes = Math.max(0, now - at) / MINUTE_MS;
  return minutes < 1 ? 'just now' : `${minutes < 60 ? `${Math.floor(minutes)} min` : minutes < 48 * 60 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 1440)} d`} ago`;
}

/** How old what a pack holds is, whether its last forecast hour has passed, and whether any held run was retained. */
const age = (pack: Pack, now: number): { text: string; past: boolean; retained: boolean; cycle: string | null } | null => {
  const at = packAsOf(pack);
  if (at === null) return null;
  const held = pack.builds.filter(build => build.held);
  const retained = packRetained(pack);
  const oldestRetained = retained
    ? held.filter(build => build.retained).reduce((oldest, build) => ((build.heldAt ?? 0) < (oldest.heldAt ?? 0) ? build : oldest))
    : null;
  return {
    text: agoText(at, now),
    past: Math.max(...held.map(build => build.throughMs)) < now,
    retained,
    cycle: oldestRetained ? formatCycle(oldestRetained.cycle) : null
  };
};

/** How far a pack reaches, under its name: `62 × 48 km`. */
const facts = ({ bounds: [west, south, east, north] }: Pack): string => {
  const wide = ((east < west ? east + 360 : east) - west) * Math.cos((south + north) / 2 * Math.PI / 180) * KM_PER_DEGREE, tall = (north - south) * KM_PER_DEGREE;
  return `${Math.round(wide)} × ${Math.round(tall)} km`;
};

/** Whether `pack` is whole in the run the device serves. */
const ready = (pack: Pack, packs: readonly Pack[], now = Date.now(), served: ReadonlyMap<string, string> = servedBuilds(packs, now)): boolean =>
  packWhole(pack, AIRSPACE_TAG, now, served);
/**
 * Whether a worker is active for this scope, which serves what is stored on the next load. Without one (a registration that
 * failed, or one still installing) nothing draws offline, so no area shows its check.
 */
const shell = signal(false);
export const statusOf = (pack: Pack, state: PacksState, now = Date.now(), served: ReadonlyMap<string, string> = servedBuilds(state.packs, now)): PackStatus =>
  state.active?.id === pack.id ? 'active' : shell.value && ready(pack, state.packs, now, served) ? 'whole' : state.busy ? 'waiting' : 'stopped';
/** The list's order: what is downloading, what waits, what stopped, then the newest area first. */
const ORDER: readonly PackStatus[] = ['active', 'waiting', 'stopped', 'whole'];
const listed = (packs: readonly Pack[], state: PacksState, now = Date.now(), served: ReadonlyMap<string, string> = servedBuilds(state.packs, now)): Pack[] =>
  [...packs].sort((a, b) => ORDER.indexOf(statusOf(a, state, now, served)) - ORDER.indexOf(statusOf(b, state, now, served)) || b.createdAt - a.createdAt);
const percent = (active: NonNullable<PacksState['active']>): string => `${active.total ? Math.floor(active.done / active.total * 100) : 0}%`;

/** Delete takes two presses on the same spot: the first arms it for `ARMED_MS`. */
function DeleteButton({ name, onDelete }: { name: string; onDelete(): void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (!armed) return; const timer = setTimeout(() => setArmed(false), ARMED_MS); return () => clearTimeout(timer); }, [armed]);
  return (
    <button type="button" class="packs-tool" data-armed={armed ? '' : undefined} aria-label={armed ? `Confirm delete ${name}` : `Delete ${name}`}
      onClick={() => { if (armed) onDelete(); else setArmed(true); }}>
      <Glyph id={armed ? 'check' : 'trash'} width={18} height={18} />
    </button>
  );
}

/** The pack's own cycle label (e.g. `12Z`) when it holds a live run that differs from the globally served one. */
export const fallbackCycle = (pack: Pack, packs: readonly Pack[], now: number, served: ReadonlyMap<string, string> = servedBuilds(packs, now)): string | null => {
  const live = pack.builds.filter(build => build.held && keptUntil(build) > now);
  const satisfied = new Set(live.filter(build => served.get(build.model) === build.buildId).map(build => build.model));
  const fallback = live.filter(build => !satisfied.has(build.model));
  if (!fallback.length) return null;
  const newest = fallback.reduce((best, build) => (build.cycle > best.cycle || (build.cycle === best.cycle && (build.heldAt ?? 0) > (best.heldAt ?? 0)) ? build : best));
  return formatCycle(newest.cycle);
};

/** A row's state, in the slot beside its name: the percent over a bar, a waiting mark, the age of what it holds, or retry. */
export function RowState({ pack, state, onRetry, now = Date.now(), served, status }: {
  pack: Pack; state: PacksState; onRetry(): void; now?: number; status?: PackStatus; served?: ReadonlyMap<string, string>;
}) {
  const resolvedServed = served ?? (status === undefined || status === 'stopped' ? servedBuilds(state.packs, now) : undefined);
  const resolvedStatus = status ?? statusOf(pack, state, now, resolvedServed);
  const last = age(pack, now);
  if (resolvedStatus === 'active') return (
    <span class="packs-state" data-status="active">
      <span>{percent(state.active!)}</span>
      <progress aria-label={`Downloading ${pack.name}`} max={Math.max(1, state.active!.total)} value={state.active!.done} />
    </span>
  );
  if (resolvedStatus === 'waiting') return <span class="packs-state" data-status="waiting" role="img" aria-label="Waiting"><Glyph id="busy" width={16} height={16} /></span>;
  const label = (cycle: string | null) => cycle ? `${cycle} · ${last!.text}` : last!.text;
  // Stopped short: the forecasts it holds still say how old they are (and their own cycle when different from the served run), beside the retry.
  if (resolvedStatus === 'stopped') {
    const cycle = fallbackCycle(pack, state.packs, now, resolvedServed) ?? last?.cycle ?? null;
    return (
      <>
        {last ? (
          <span class="packs-state" data-retained={last.retained ? '' : undefined} data-tone={last.past ? 'warn' : undefined}>
            {last.retained ? <span class="packs-retained" data-tone="warn">Retained</span> : null}
            <span>{label(cycle)}</span>
          </span>
        ) : null}
        <button type="button" class="packs-tool packs-state" data-tone="warn" aria-label={`Retry ${pack.name}`} onClick={event => { event.stopPropagation(); onRetry(); }}><Glyph id="retry" width={18} height={18} /></button>
      </>
    );
  }
  return (
    <span class="packs-state" data-status="whole" data-retained={last?.retained ? '' : undefined} data-tone={last?.past ? 'warn' : undefined}>
      {last?.retained ? <span class="packs-retained" data-tone="warn">Retained</span> : null}
      {last ? <span>{label(last.cycle)}</span> : null}
    </span>
  );
}

/** A pack's state at its corner on the map, so each area says where it stands with the panel closed: percent, waiting, held, or retry. */
function Mark({ pack, state, pending, now, served, place, onRetry }: { pack: Pack; state: PacksState; pending: boolean; now: number; served: ReadonlyMap<string, string>; place(mark: HTMLElement): void; onRetry(): void }) {
  const status = pending ? 'waiting' : statusOf(pack, state, now, served), [west, south, east, north] = pack.bounds, at = `${west},${north},${east < west ? east + 360 : east},${south}`;
  // An area that follows a star or the route says so only while it is not whole: the Settings button's mark covers the rest.
  if (status === 'whole' && followsSaved(pack)) return null;
  const mark = { class: 'packs-mark', 'data-at': at, 'data-status': status, ref: (el: HTMLElement | null) => { if (el) place(el); } };
  if (status === 'stopped') return <button type="button" {...mark} aria-label={`Retry ${pack.name}`} onClick={onRetry}><Glyph id="retry" width={12} height={12} /></button>;
  return (
    <span {...mark} data-tone={status === 'whole' && age(pack, now)?.past ? 'warn' : undefined}
      role="img" aria-label={`${pack.name}: ${status === 'active' ? percent(state.active!) : status === 'whole' ? 'downloaded' : 'waiting'}`}>
      {status === 'active' ? percent(state.active!) : <Glyph id={status === 'whole' ? 'check' : 'busy'} width={12} height={12} />}
    </span>
  );
}

/** Whether the device has room for `size`, including overlapping-run headroom; true when quota is unknown. */
export const hasRoom = (size: Pick<PackEstimate, 'map' | 'weather' | 'headroom'> | null, usage: number | null, quota: number | null): boolean =>
  size === null || usage === null || quota === null || size.map + size.weather + size.headroom < quota - usage;

/** Storage bar and persistence status inside the downloads popover. */
export function StorageStatus({ usage, quota, persisted, failed }: Pick<PacksState, 'usage' | 'quota' | 'persisted' | 'failed'>) {
  if (usage === null && persisted === null) return null;
  return (
    <div class="packs-storage" data-tone={failed === 'full' ? 'warn' : undefined}>
      {usage !== null ? (
        <>
          <progress aria-label="Storage used" max={quota ?? usage} value={usage} />
          <span>{megabytes(usage)}</span>
        </>
      ) : null}
      {persisted !== null ? (
        <span class="packs-persist" data-persisted={persisted ? '' : undefined} data-tone={persisted ? undefined : 'warn'}>
          {persisted ? 'Persistent' : 'Temporary'}
        </span>
      ) : null}
    </div>
  );
}

/** What a download of the frame takes: the map, and the forecasts over it. */
type Size = Awaited<ReturnType<Packs['estimate']>>;
/** The frame the last press of Download took, and the pack it made. */
interface Kept { readonly frame: string; readonly id: string }

const pointName = (deps: PackSessionDeps, point: PackPoint) => deps.launch(point, 1)?.name ?? pointKey(point);
const THROUGH_CACHE_MAX = 32;
const throughCache = new Map<string, Intl.DateTimeFormat>();
/** @internal */
export const through = (timeZone = 'UTC'): Intl.DateTimeFormat => {
  const cached = throughCache.get(timeZone);
  if (cached) return cached;
  const format = new Intl.DateTimeFormat(undefined, {
    weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone, timeZoneName: timeZone === 'UTC' ? 'short' : undefined
  });
  if (throughCache.size >= THROUGH_CACHE_MAX) {
    const oldest = throughCache.keys().next().value;
    if (oldest !== undefined) throughCache.delete(oldest);
  }
  throughCache.set(timeZone, format);
  return format;
};
const windgrams = (count: number) => `${count} Windgram${count === 1 ? '' : 's'}`;
const ROUTE_SHORT_MS = 12 * HOUR_MS;
function routeDaysLabel(days: RouteDays | undefined, now: number, format?: (ms: number) => string): { text: string; short: string } | null {
  if (!days || days.held >= days.total) return null;
  if (!days.held || (days.throughMs !== undefined && days.throughMs <= now)) return { text: 'No route', short: '0' };
  if (format && days.throughMs !== undefined) return { text: `Route → ${format(days.throughMs)}`, short: `${days.held} d` };
  if (days.throughMs !== undefined && days.throughMs - now < ROUTE_SHORT_MS) {
    const hours = Math.max(1, Math.round((days.throughMs - now) / HOUR_MS));
    return { text: `Route ${hours} h`, short: `${hours} h` };
  }
  return { text: `Route ${days.held} d`, short: `${days.held} d` };
}

function FrameEstimate({ size, bounds, deps, stale, now }: { size: PackEstimate; bounds: GeographicBounds; deps: PackSessionDeps; stale: boolean; now: number }) {
  const [expanded, setExpanded] = useState<PackEstimate | null>(null);
  const label = `Map ${megabytes(size.map)}, weather ${megabytes(size.weather)}`;
  const bytes = <span class="packs-bytes" aria-label={label}><Glyph id="terrain" width={14} height={14} />{megabytes(size.map)}<Glyph id="wind" width={14} height={14} />{megabytes(size.weather)}</span>;
  if (stale || !online.value) return bytes;
  const count = windgrams(size.points.length);
  const route = routeDaysLabel(size.routeDays, now);
  const time = expanded === size ? through(deps.zone?.(size.points.length === 1 ? size.points[0]! : centre(bounds))) : null;
  return (
    <details class="packs-plan pop" onToggle={event => setExpanded(event.currentTarget.open ? size : null)}>
      <summary class="packs-tool" aria-label={`${label}, ${count} planned${route ? `, ${route.text}` : ''}`}>
        {bytes}
        <span>{route ? `${count} · ${route.text}` : count} <Glyph id="info" width={12} height={12} /></span>
        <span class="packs-compact"><Glyph id="windgram" width={14} height={14} />{size.points.length}{route ? <><Glyph id="route-planner" width={12} height={12} />{route.short}</> : null}<Glyph id="info" width={12} height={12} /></span>
      </summary>
      {time && (
        <div class="packs-pop pop-body">
          <strong>Planned · {count}{route ? ` · ${route.text}` : ''}</strong>
          <span class="packs-compact">{label}</span>
          {size.points.map(at => <span key={pointKey(at)}>{pointName(deps, at)}</span>)}
          <strong>{size.builds.length ? 'Forecast through' : 'No forecast'}</strong>
          {size.builds.map(run => {
            const runRoute = routeDaysLabel(run.routeDays, now, ms => time.format(ms));
            return (
              <div key={run.model}>
                <span>{modelLabel(run.model)}{runRoute ? ` · ${runRoute.text}` : ''}</span>
                <time>{time.format(run.throughMs)}</time>
              </div>
            );
          })}
        </div>
      )}
    </details>
  );
}

function Windgrams({ packs, pack, pin, deps }: { packs: BrowserPacks; pack: Pack; pin: PackPoint; deps: PackSessionDeps }) {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof inventory>>>([]);
  const [size, setSize] = useState<number | null>(null);
  const [replace, setReplace] = useState('');
  const held = packs.state.value.packs, valid = deps.instant?.() ?? null;
  const launch = deps.launch(pin, 50);
  const point = launch && 'lat' in launch && 'lon' in launch ? launch as PackPoint : pin;
  const key = pointKey(point);
  const inside = withinGeographicBounds(point.lat, point.lon, pack.bounds);
  const fresh = inside && !pack.points?.some(item => pointKey(item) === key);
  const full = (pack.added?.length ?? 0) >= MAX_EXTRA_POINTS;
  const name = (at: PackPoint) => pointName(deps, at);
  useEffect(() => {
    let current = true;
    setRows([]);
    void inventory(pack, held, valid, Date.now(), apiBaseUrl.replace(/\/+$/, '')).then(list => {
      if (current) setRows(list);
    }, () => {});
    return () => { current = false; };
  }, [pack, held, valid]);
  useEffect(() => {
    let current = true;
    setSize(null);
    if (fresh) void packs.pointSize(pack, { lat: point.lat, lon: point.lon }).then(bytes => { if (current) setSize(bytes); }, () => {});
    return () => { current = false; };
  }, [packs, pack, fresh, point.lat, point.lon]);
  return (
    <div class="packs-windgrams">
      {rows.map(({ point: at, models }) => {
        const fmt = models.length ? through(deps.zone?.(at)) : null;
        return (
          <div key={pointKey(at)}>
            <strong>{name(at)}</strong>
            {fmt ? models.map(run => (
              <div key={run.buildId}>
                <span>{modelLabel(run.model)}</span>
                <time>{fmt.format(run.throughMs)}</time>
                <span>{run.status}</span>
              </div>
            )) : <span>Queued</span>}
          </div>
        );
      })}
      {fresh && full ? (
        <select aria-label="Replace point" value={replace} onChange={event => setReplace(event.currentTarget.value)}>
          <option value="">Replace point</option>
          {pack.added?.map(item => <option key={pointKey(item)} value={pointKey(item)}>{name(item)}</option>)}
        </select>
      ) : null}
      {fresh ? (
        <button class="packs-name" disabled={!online.value || size === null || (full && !replace) || packs.state.value.busy}
          onClick={() => void packs.addPoint(pack.id, { lat: point.lat, lon: point.lon }, full ? replace : undefined)}>
          <span>Add point<small>{name(point)}</small></span>
          {size === null ? '—' : megabytes(size)}
        </button>
      ) : null}
    </div>
  );
}

function Transfer({ packs, pack, download }: { packs: BrowserPacks; pack: Pack; download(id: string): void }) {
  const connected = online.value;
  const [size, setSize] = useState<PackEstimate | null>(null);
  useEffect(() => {
    const stop = new AbortController();
    setSize(null);
    if (connected) void packs.estimate(pack, stop.signal).then(value => { if (!stop.signal.aborted) setSize(value); }, () => {});
    return () => stop.abort();
  }, [pack, packs, connected]);
  return (
    <button type="button" class="packs-name packs-transfer" disabled={!connected || packs.state.value.busy}
      onClick={() => download(pack.id)} aria-label={`Download ${pack.name}`}>
      <span>Download<small>{pack.name}</small></span>
      <Glyph id="terrain" width={14} height={14} />{size ? megabytes(size.map) : '—'}
      <Glyph id="wind" width={14} height={14} />{size ? megabytes(size.weather) : '—'}
    </button>
  );
}

function Panel({ packs, tab, pin, deps, onPolicy, bounds, bytes, stale, kept, listOpen, picked, clock, onFrame, onDownload, onClose, onFly, onRetry, onDelete }: {
  packs: BrowserPacks; tab: boolean; bounds: Signal<GeographicBounds | null>; bytes: Signal<Size | null>; stale: Signal<boolean>; kept: Signal<Kept | null>; listOpen: Signal<boolean>; picked: Signal<string | null>; clock: Signal<number>;
  pin: Signal<PackPoint | null>; deps: PackSessionDeps;
  onPolicy(): void; onFrame(): void; onDownload(): void; onClose(): void; onFly(pack: Pack): void; onRetry(id?: string): void; onDelete(pack: Pack): void;
}) {
  void clock.value;
  const now = Date.now(), state = packs.state.value, { packs: held, active, failed, usage, quota, persisted, busy } = state;
  const served = servedBuilds(held, now);
  const room = hasRoom(bytes.value, usage, quota);
  // The pack this frame was downloaded as: the button shows its state in place of its label.
  // Or an area that covers it and is downloading, or stopped before it held a run: a second press, after a reload too, makes no second area.
  const mine = (kept.value && bounds.value && kept.value.frame === bounds.value.join() ? held.find(pack => pack.id === kept.value!.id) : undefined)
    ?? (bounds.value ? held.find(pack => !ready(pack, held, now, served) && (busy || !pack.builds.some(build => build.held)) && covers([pack.bounds], bounds.value!)) : undefined);
  // Between the press and the pack's first listing the button already waits, so a second press cannot make a second pack.
  // A frame the held areas already cover has nothing to download.
  const status = mine ? statusOf(mine, state, now, served) : kept.value && bounds.value && kept.value.frame === bounds.value.join() ? 'waiting'
    : shell.value && bounds.value && covers(held.filter(pack => ready(pack, held, now, served)).map(pack => pack.bounds), bounds.value) ? 'whole' : null, overall = packs.progress();
  const stopped = !busy && (failed !== null || (held.length > 0 && !shell.value) || held.some(pack => !ready(pack, held, now, served)));
  // Ordered when the list opens or an area comes or goes: a row never moves under the finger as its download ends.
  const ids = held.map(pack => pack.id).join();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-ordered only on open or a change of areas, never on progress
  const order = useMemo(() => listed(held, state, now, served).map(pack => pack.id), [listOpen.value, ids]);
  const [expanded, setExpanded] = useState('');
  const keep = keepNoted(tab, held.length);
  const wifiDetect = canDetectWifi();
  const next = held.find(pack => pack.id === (picked.value ?? order[0]));
  // The frame is what downloads: measured once drawn, and again when the line moves its bottom edge.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `onFrame` is the session's one `measure`
  useLayoutEffect(() => onFrame(), [keep]);
  return (
    <>
      <div class="packs-frame" data-off={bounds.value ? undefined : ''} data-keep={keep ? '' : undefined} />
      <section class="packs-sheet glass" aria-label="Downloads">
        <KeepNote shown={keep} />
        <details class="packs-menu pop" open={listOpen.value} onToggle={event => { listOpen.value = (event.currentTarget as HTMLDetailsElement).open; }}>
          <summary class="packs-tool" aria-label="Downloaded areas" data-tone={stopped ? 'warn' : undefined}>
            <Glyph id="field" width={20} height={20} /><span class="packs-count">{held.length}</span>
            {overall !== null ? <progress class="packs-pass" aria-hidden="true" max={1} value={overall} /> : null}
          </summary>
          <div class="packs-pop pop-body">
            <div class="packs-network">
              <select aria-label="Automatic downloads" value={wifiDetect ? syncPolicy() : syncPolicy() === 'any' ? 'any' : 'manual'} onChange={event => {
                setSyncPolicy(event.currentTarget.value as SyncPolicy);
                onPolicy();
              }}>
                <option value="manual">Manual</option>
                {wifiDetect ? <option value="wifi">Wi-Fi when detected</option> : null}
                <option value="any">Any network</option>
              </select>
              {busy ? <button type="button" class="packs-name" onClick={() => packs.cancel()}>Cancel</button> : null}
            </div>
            {listOpen.value && next && !busy ? <Transfer packs={packs} pack={next} download={onRetry} /> : null}
            <ul class="packs-list">
              {order.flatMap(id => held.find(pack => pack.id === id) ?? []).map(pack => {
                const rowStatus = statusOf(pack, state, now, served);
                const route = routeDaysLabel(packRouteDays(pack, now, served), now);
                return (
                  <li key={pack.id} data-picked={picked.value === pack.id ? '' : undefined}>
                    <button type="button" class="packs-name" aria-expanded={expanded === pack.id} onClick={() => { setExpanded(expanded === pack.id ? '' : pack.id); onFly(pack); }}><span>{pack.name}<small>{facts(pack)} · {windgrams(pack.points?.length ?? 0)}</small>{route ? <small>{route.text}</small> : null}</span></button>
                    {/* The map, held once and kept: apart from the forecasts beside it, which are what a refresh fetches. */}
                    <span class="packs-part" data-held={packMap(pack) ? '' : undefined} data-tone={packMap(pack) || rowStatus !== 'stopped' ? undefined : 'warn'} role="img" aria-label={packMap(pack) ? 'Map downloaded' : 'Map not downloaded'}><Glyph id="terrain" width={16} height={16} /></span>
                    <RowState pack={pack} state={state} now={now} status={rowStatus} served={served} onRetry={() => onRetry(pack.id)} />
                    {followsSaved(pack)
                      ? <span class="packs-tool packs-saved"><Glyph id={pack.id === 'route' ? 'route-planner' : 'star'} width={18} height={18} /></span>
                      : <DeleteButton name={pack.name} onDelete={() => onDelete(pack)} />}
                    {expanded === pack.id && listOpen.value && pin.value ? <Windgrams key={clock.value} packs={packs} pack={pack} pin={pin.value} deps={deps} /> : null}
                  </li>
                );
              })}
            </ul>
            <StorageStatus usage={usage} quota={quota} persisted={persisted} failed={failed} />
          </div>
        </details>
        <div class="packs-size" role={bounds.value ? undefined : 'status'} data-stale={stale.value ? '' : undefined} data-tone={room ? undefined : 'warn'}>{bounds.value && bytes.value !== null && !status ? (
          <FrameEstimate size={bytes.value} bounds={bounds.value} deps={deps} stale={stale.value} now={now} />
        ) : bounds.value ? null : `Zoom in · ${MAX_SIDE_KM} km max`}</div>
        {stopped && status !== 'stopped' ? (
          <button type="button" class="packs-tool" data-tone="warn" aria-label="Retry downloads" onClick={() => onRetry()}><Glyph id="retry" width={20} height={20} /></button>
        ) : null}
        {/* One button through every state, so it keeps the focus the press gave it. */}
        <button type="button" class="packs-download" data-status={status ?? undefined} disabled={!online.value || (!status && (!bounds.value || !room))}
          aria-disabled={status && status !== 'stopped' ? 'true' : undefined}
          aria-label={status === 'active' ? 'Downloading' : status === 'whole' ? 'Downloaded' : status === 'waiting' ? 'Waiting' : status === 'stopped' ? 'Retry download' : undefined}
          style={status === 'active' && active!.total ? { '--progress': active!.done / active!.total } : undefined}
          onClick={status === 'stopped' ? () => onRetry(mine?.id) : status ? undefined : onDownload}>
          {status === 'active' ? percent(active!) : status ? <Glyph id={status === 'whole' ? 'check' : status === 'waiting' ? 'busy' : 'retry'} width={20} height={20} /> : 'Download'}
        </button>
        <button type="button" class="packs-tool packs-close" aria-label="Close downloads" title="Close (Esc)" onClick={onClose}><Glyph id="close" width={16} height={16} /></button>
      </section>
    </>
  );
}

/** Registrations and removals so far: a worker that activates late sets `shell` only if no other change came after it. */
let generation = 0;
/** Sets `shell` from the registration as it now is, after a registration, a failed one, or a removal. */
async function followWorker(): Promise<void> {
  const turn = ++generation, registration = await navigator.serviceWorker.getRegistration().catch(() => undefined);
  if (turn !== generation) return;
  shell.value = Boolean(registration?.active);
  const pending = registration?.active ? null : registration?.installing ?? registration?.waiting;
  pending?.addEventListener('statechange', () => { if (turn === generation && pending.state === 'activated') shell.value = true; });
}

export const createPackSession: PackPanelModule['createPackSession'] = deps => {
  const { map } = deps, host = deps.root.querySelector<HTMLElement>('#packs-host')!;
  // Resolves once a worker is active for this scope: at once on a device that has one, after the install on a first download.
  // A worker already controlling the page is active, so the first progress report does not flash a warning.
  if ('serviceWorker' in navigator) {
    if (navigator.serviceWorker.controller) shell.value = true;
    void navigator.serviceWorker.ready.then(() => { if (!generation) shell.value = true; });
  }
  const packs = browserPacks(apiBaseUrl, followWorker, deps.foreground);
  const pin = signal<PackPoint | null>(null);
  const bounds = signal<GeographicBounds | null>(null), bytes = signal<Size | null>(null), stale = signal(false), kept = signal<Kept | null>(null), listOpen = signal(false), picked = signal<string | null>(null);
  const deleted = new Set<string>(), pending = signal<Pack | null>(null), clock = signal(Date.now());
  // The list alone, not the state: progress changes the state ten times a second, and what reads the list must not run for each.
  const stored = computed(() => packs.state.value.packs);
  // An iOS browser tab, where Add to Home Screen is the way to keep storage.
  const tab = iosBrowserTab();
  let open = false, asked = false, iosHinted = false, estimating: AbortController | null = null, timer: ReturnType<typeof setTimeout> | undefined;
  const stopExpiry = effect(() => {
    void clock.value;
    const now = Date.now(), next = nextExpiry(stored.value, now);
    if (next === null) return;
    const expiryTimer = setTimeout(() => { clock.value = Date.now(); }, Math.min(Math.max(1, next - now), MAX_TIMER_MS));
    return () => { clearTimeout(expiryTimer); };
  });
  const stopProgress = effect(() => {
    void clock.value;
    const state = packs.state.value, { packs: held, busy, failed, active } = state, fraction = packs.progress(), workerReady = shell.value;
    // Whole percents: the progress marks redraw at most a hundred times a download.
    const now = Date.now(), served = servedBuilds(held, now), states = new Map<string, PackState>();
    for (const pack of held) {
      const status = statusOf(pack, state, now, served);
      states.set(pack.id, status === 'active'
        ? { status, percent: active!.total ? Math.floor(active!.done / active!.total * 100) : 0 }
        : { status });
    }
    const models = workerReady ? new Set(selectHeldBuilds(held, now).latest.keys()) as ReadonlySet<ModelId> : new Set<ModelId>();
    const areas = workerReady ? heldBoxes(held, now, undefined, served) : [];
    deps.progress(
      fraction === null ? (busy ? 0 : null) : Math.floor(fraction * 100) / 100,
      !busy && (failed !== null || (held.length > 0 && !workerReady) || held.some(pack => !ready(pack, held, now, served))),
      workerReady && held.length > 0 && held.every(pack => ready(pack, held, now, served)),
      states,
      models,
      areas
    );
  });
  // A pilot who pressed Download and filled the device is told once; the storage line shows it after.
  let full = false;
  const stopFull = effect(() => { const now = packs.state.value.failed === 'full'; if (now && !full && asked) deps.hint('Storage full'); full = now; });
  const saved = (): SavedPlaces => {
    const { saved: launches, recent } = deps.launches();
    const kept = offlineRoute();
    return { launches, recent, route: kept ? decodeRoute(kept) : null };
  };
  const sync = (route = false) => {
    clock.value = Date.now();
    const places = saved();
    if (!online.peek() || (!route && !autoDownload(syncPolicy()))) return packs.retitle(places);
    return packs.sync(places, route, route ? ROUTE_PACK : undefined);
  };
  const resume = (refresh = false) => {
    const now = Date.now();
    clock.value = now;
    const { packs: held, busy, failed } = packs.state.value;
    if (!busy && failed !== 'full' && autoDownload(syncPolicy())) {
      const served = !refresh && !failed ? servedBuilds(held, now) : undefined;
      if (refresh || failed || held.some(pack => !ready(pack, held, now, served))) void sync();
    }
  };
  const catchUp = () => {
    if (!autoDownload(syncPolicy())) packs.cancel(true);
    else resume(true);
  };
  const stopNetwork = onPolicyChange(catchUp);

  const retry = async (id?: string): Promise<void> => {
    if (!online.peek()) return;
    asked = true;
    await packs.sync(saved(), true, id);
  };
  // Each area's state sits at its corner on the map.
  const marks = Object.assign(document.createElement('div'), { className: 'packs-marks' });
  const container = map.getContainer();
  container.append(marks);
  // On a short screen the peek button sits directly below the credits.
  const viewport = () => ({ width: container.clientWidth, left: container.clientHeight <= 560 ? 68 : 8 });
  let room = viewport();
  const offscreen = (a: number, b: number) => Math.max(a, b) <= 0 || Math.min(a, b) >= room.width;
  const place = (mark: HTMLElement) => {
    const [west, north, east, south] = mark.dataset.at!.split(',').map(Number);
    let at = map.project([west!, north!]), far = map.project([east!, south!]);
    // When the map turns, either diagonal can reach the viewport or extend below the model.
    let bottom = Math.max(at.y, far.y);
    if (map.getBearing() % 90) {
      const ne = map.project([east!, north!]), sw = map.project([west!, south!]);
      bottom = Math.max(bottom, ne.y, sw.y);
      if (offscreen(at.x, far.x)) { at = ne; far = sw; }
    }
    mark.hidden = offscreen(at.x, far.x) || Math.hypot(far.x - at.x, far.y - at.y) < MARK_ROOM * Math.SQRT2;
    if (mark.hidden) return;
    // The 44 px target extends 8 px left and 36 px right of the anchor.
    const x = Math.round(Math.max(room.left, Math.min(at.x, far.x)));
    const top = Math.round(Math.min(at.y, far.y));
    const y = `clamp(${top}px, var(--topbar-clearance, 56px) + ${x < 68 ? 96 : 64}px, ${Math.round(bottom) - MARK_ROOM}px)`;
    mark.style.transform = `translate(min(${x}px, 100dvw - var(--rail-inset, 68px) - 36px), ${y})`;
  };
  /** The areas on the map: the stored ones, and the one just pressed until it is listed. */
  const areas = (): readonly Pack[] => { const list = stored.value, next = pending.value; return next && !list.some(pack => pack.id === next.id) ? [...list, next] : list; };
  const move = () => { for (const mark of marks.children as HTMLCollectionOf<HTMLElement>) place(mark); };
  map.on('resize', () => { room = viewport(); move(); });
  map.on('move', move);
  // Listed, the pressed area is the stored one.
  const stopPending = effect(() => { const next = pending.value; if (next && packs.state.value.packs.some(pack => pack.id === next.id)) pending.value = null; });
  const stopMarks = effect(() => {
    void clock.value;
    const state = packs.state.value, now = Date.now(), served = servedBuilds(state.packs, now);
    render(<>{areas().map(pack => <Mark key={pack.id} pack={pack} state={state} pending={pack === pending.value} now={now} served={served} place={place} onRetry={() => retry(pack.id)} />)}</>, marks);
  });

  let drawn: readonly Pack[] | null = null, drawnModel: ModelId | null = null, drawnClock = -1;
  const draw = () => {
    const list = areas(), tick = clock.peek(), now = Date.now(), model = deps.model?.peek() ?? null;
    let served: Map<string, string> | undefined;
    const getServed = () => (served ??= servedBuilds(list, now));
    try {
      const source = map.getSource<maplibregl.GeoJSONSource>(SOURCE);
      if (source) {
        if (drawn !== list) {
          source.setData(outline(list));
          map.getSource<maplibregl.GeoJSONSource>(HELD)?.setData(shade(list, now, getServed()));
          map.getSource<maplibregl.GeoJSONSource>(SCRIM)?.setData(scrim(list, now, model, getServed()));
        } else if (drawnClock !== tick) {
          map.getSource<maplibregl.GeoJSONSource>(HELD)?.setData(shade(list, now, getServed()));
          map.getSource<maplibregl.GeoJSONSource>(SCRIM)?.setData(scrim(list, now, model, getServed()));
        } else if (drawnModel !== model) {
          map.getSource<maplibregl.GeoJSONSource>(SCRIM)?.setData(scrim(list, now, model, getServed()));
        }
      } else {
        const style = getComputedStyle(deps.root);
        const colour = style.getPropertyValue('--av-accent').trim() || 'currentColor';
        const ink = style.getPropertyValue('--av-ink').trim() || '#16324f';
        map.addSource(SCRIM, { type: 'geojson', data: scrim(list, now, model, getServed()) });
        map.addLayer({ id: SCRIM, type: 'fill', source: SCRIM, paint: { 'fill-color': ink, 'fill-antialias': false } });
        map.addSource(HELD, { type: 'geojson', data: shade(list, now, getServed()) });
        // Edge to edge without seams: the boxes share their sides.
        map.addLayer({ id: HELD, type: 'fill', source: HELD, paint: { 'fill-color': colour, 'fill-antialias': false } });
        map.addSource(SOURCE, { type: 'geojson', data: outline(list) });
        map.addLayer({ id: LAYER, type: 'line', source: SOURCE, paint: { 'line-color': colour, 'line-dasharray': [2, 1.5] } });
      }
      // Held areas stay outlined on the map, fainter with the panel closed; while an area is chosen, what is held is shaded.
      // Offline, everything outside held coverage dims so the pilot sees where stored forecasts end.
      const mine: maplibregl.ExpressionSpecification = ['==', ['get', 'id'], picked.value ?? ''];
      map.setPaintProperty(LAYER, 'line-width', ['case', mine, 4, open ? 2 : 1]);
      map.setPaintProperty(LAYER, 'line-opacity', ['case', mine, 1, open ? 1 : 0.55]);
      map.setPaintProperty(HELD, 'fill-opacity', open ? 0.22 : 0);
      map.setPaintProperty(SCRIM, 'fill-opacity', !online.value && !open && shell.value && heldBoxes(list, now, model, getServed()).length > 0 ? 0.42 : 0);
      // Later overlays join above these: the dim stays over the map, and the outlines stay over the dim.
      map.moveLayer(SCRIM); map.moveLayer(HELD); map.moveLayer(LAYER);
      drawn = list;
      drawnModel = model;
      drawnClock = tick;
    } catch { map.once('idle', draw); } // The style is still loading.
  };
  const invalidate = () => {
    estimating?.abort(); clearTimeout(timer);
    stale.value = true;
  };
  const measure = () => {
    invalidate();
    const frame = host.querySelector<HTMLElement>('.packs-frame'), next = frame ? frameBounds(map, frame) : null;
    if (next?.join() !== bounds.value?.join()) bounds.value = next;
    if (!next) { bytes.value = null; stale.value = false; return; }
    const controller = estimating = new AbortController();
    timer = setTimeout(async () => {
      const size = await packs.estimate(next, controller.signal, saved()).catch(() => null);
      if (!controller.signal.aborted) { bytes.value = size; stale.value = false; }
    }, ESTIMATE_DELAY_MS);
  };
  // Only a change of the list, model, network, worker, or expiry clock redraws the map.
  const stopDrawing = effect(() => { void stored.value; void pending.value; void picked.value; void online.value; void shell.value; void deps.model?.value; void clock.value; draw(); });

  function show(next: boolean): void {
    if (open === next) return;
    open = next;
    if (open) {
      const center = map.getCenter?.();
      pin.value = deps.pin?.() ?? (center ? { lat: center.lat, lon: center.lng } : null);
      if (!online.peek()) listOpen.value = true;
    }
    deps.opened(open);
    if (open) {
      if (!iosHinted && !hasPacks() && packs.state.value.packs.length === 0 && tab) {
        iosHinted = true;
        deps.hint('Add to Home Screen');
      }
      render(<Panel packs={packs} tab={tab} pin={pin} deps={deps} onPolicy={catchUp} bounds={bounds} bytes={bytes} stale={stale} kept={kept} listOpen={listOpen} picked={picked} clock={clock} onFrame={measure}
        onDownload={() => {
          const area = bounds.value, id = crypto.randomUUID();
          if (!area) return;
          kept.value = { frame: area.join(), id }; asked = true;
          // Switched off, or refused by the browser: the button offers Download again.
          const dropped = () => { if (pending.value?.id === id) pending.value = null; if (packs.state.value.packs.some(pack => pack.id === id) || deleted.delete(id)) return; if (kept.value?.id === id) kept.value = null; deps.hint('Not downloaded'); };
          const name = placeName(area, deps.launch);
          // Outlined and marked from the press: the worker and the first requests can take seconds on a weak connection.
          pending.value = { id, name, bounds: area, detail: [], createdAt: Date.now(), builds: [] };
          void packs.add({ id, name, bounds: area }, saved()).then(dropped, dropped);
          // The map comes back with the area outlined and its percent at the corner: the download needs no watching.
          show(false);
        }}
        onDelete={pack => { deleted.add(pack.id); if (pending.value?.id === pack.id) pending.value = null; if (kept.value?.id === pack.id) kept.value = null; if (picked.value === pack.id) picked.value = null; void packs.remove(pack.id); }}
        onClose={() => show(false)} onRetry={retry}
        onFly={pack => { picked.value = pack.id; const [west, south, east, north] = pack.bounds; map.fitBounds([[west, south], [east < west ? east + 360 : east, north]], { padding: 40, duration: 500 }); }} />, host);
      map.on('movestart', invalidate);
      map.on('moveend', measure);
      draw(); // The panel measured its frame as it drew.
      host.querySelector<HTMLElement>('.packs-download')?.focus();
    } else {
      invalidate();
      map.off('movestart', invalidate);
      map.off('moveend', measure);
      listOpen.value = false; picked.value = null; draw();
      render(null, host);
      deps.root.querySelector<HTMLElement>('#settings-open')?.focus();
    }
  }
  map.on('style.load', draw);
  map.once('remove', () => { invalidate(); stopExpiry(); stopDrawing(); stopPending(); stopMarks(); stopProgress(); stopFull(); render(null, marks); marks.remove(); stopNetwork(); packs.dispose(); });
  return {
    toggle: () => show(!open),
    // The open list is a popover: the dismiss stack closes it first.
    escape: () => { if (!open) return false; show(false); return true; },
    sync,
    retitle: () => { void packs.retitle(saved()); },
    retry,
    resume
  };
};
