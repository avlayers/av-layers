import { effect, signal, type Signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { render } from 'preact';
import type { GeographicBounds } from '@av/contracts/geometry';
import type { PackPanelModule, PackSessionDeps } from '../../app/pack-wiring';
import { apiBaseUrl } from '../../app/services';
import { Glyph } from '../../ui/glyphs';
import type { maplibregl } from '../map/map-controller';
import type { Pack } from './pack-store';
import { ensureWorker, removeWorker, switchedOff } from './worker-registration';
import { createPacks, followsSaved, type Packs, type SavedPlaces } from './packs';
import { decodeRoute, ROUTE_KEY } from '../route/route-model';
import './packs.css';

/** The longest side of a pack; past it the frame goes quiet and Download is off. */
const MAX_SIDE_KM = 250, KM_PER_DEGREE = 111.2;
/** How long the map rests before the frame's size is asked for. */
const ESTIMATE_DELAY_MS = 350;
const SOURCE = 'av-packs', LAYER = 'av-packs-outline';
/** How long a pressed delete waits for its second press. */
const ARMED_MS = 3_000;

const megabytes = (bytes: number): string => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
const wrap = (lon: number): number => ((lon + 180) % 360 + 360) % 360 - 180;

/** The frame's geographic box, or null when it is wider than a pack may be. */
function frameBounds(map: maplibregl.Map, frame: HTMLElement): GeographicBounds | null {
  const box = frame.getBoundingClientRect(), origin = map.getContainer().getBoundingClientRect();
  const corners = ([[box.left, box.top], [box.right, box.top], [box.right, box.bottom], [box.left, box.bottom]] as const).map(([x, y]) => map.unproject([x - origin.left, y - origin.top]));
  const lons = corners.map(corner => corner.lng), lats = corners.map(corner => corner.lat);
  const west = Math.min(...lons), east = Math.max(...lons), south = Math.max(-85, Math.min(...lats)), north = Math.min(85, Math.max(...lats));
  const side = Math.max(north - south, (east - west) * Math.cos((south + north) / 2 * Math.PI / 180)) * KM_PER_DEGREE;
  return box.width < 1 || !(north > south) || !(side > 0) || side > MAX_SIDE_KM ? null : [wrap(west), south, wrap(east), north];
}

const outline = (packs: readonly Pack[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: packs.map(({ bounds: [west, south, east, north] }) => {
  const right = east < west ? east + 360 : east;
  return { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[west, south], [right, south], [right, north], [west, north], [west, south]] } };
}) });

const placeName = (bounds: GeographicBounds, launch: PackSessionDeps['launch']): string => {
  const [west, south, east, north] = bounds, lat = (south + north) / 2, lon = wrap(west + ((east < west ? east + 360 : east) - west) / 2);
  const name = launch({ lat, lon }, (north - south) * KM_PER_DEGREE * 500)?.name;
  return name ?? `${Math.abs(lat).toFixed(1)}°${lat < 0 ? 'S' : 'N'} ${Math.abs(lon).toFixed(1)}°${lon < 0 ? 'W' : 'E'}`;
};

/** The last hour a pack holds, as the timeline names it: `Sat 18`. */
const through = (pack: Pack): string => {
  const held = pack.builds.filter(build => build.held);
  if (!held.length) return '';
  return new Date(Math.max(...held.map(build => build.throughMs))).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', hour12: false });
};

/** Delete takes two presses on the same spot: the first arms it for `ARMED_MS`. */
function DeleteButton({ name, onDelete }: { name: string; onDelete(): void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (!armed) return; const timer = setTimeout(() => setArmed(false), ARMED_MS); return () => clearTimeout(timer); }, [armed]);
  return (
    <button type="button" class="packs-tool" data-tone={armed ? 'warn' : undefined} aria-label={armed ? `Confirm delete ${name}` : `Delete ${name}`}
      onClick={() => { if (armed) onDelete(); else setArmed(true); }}>
      <Glyph id={armed ? 'check' : 'trash'} width={18} height={18} />
    </button>
  );
}

function Panel({ packs, bounds, bytes, stale, kept, listOpen, onDownload, onClose, onFly, onRetry }: {
  packs: Packs; bounds: Signal<GeographicBounds | null>; bytes: Signal<number | null>; stale: Signal<boolean>; kept: Signal<string | null>; listOpen: Signal<boolean>;
  onDownload(): void; onClose(): void; onFly(pack: Pack): void; onRetry(): void;
}) {
  const { packs: held, active, failed, usage, quota } = packs.state.value;
  const room = bytes.value === null || usage === null || quota === null || bytes.value < quota - usage;
  return (
    <>
      <div class="packs-frame" data-off={bounds.value ? undefined : ''} />
      <section class="packs-sheet glass" aria-label="Downloads">
        <details class="packs-menu" data-empty={held.length ? undefined : ''} open={listOpen.value && held.length > 0} onToggle={event => { listOpen.value = (event.currentTarget as HTMLDetailsElement).open; }}>
          <summary class="packs-tool" aria-label="Downloaded areas">
            <Glyph id="field" width={20} height={20} /><span class="packs-count">{held.length}</span>
          </summary>
          <div class="packs-pop">
            <ul class="packs-list">
              {held.map(pack => (
                <li key={pack.id}>
                  <button type="button" class="packs-name" onClick={() => onFly(pack)}>
                    <span>{pack.name}</span>
                    {active?.id === pack.id
                      ? <progress class="packs-progress" aria-label={`Downloading ${pack.name}`} max={Math.max(1, active.total)} value={active.done} />
                      : <span class="packs-through">{through(pack)}</span>}
                  </button>
                  {followsSaved(pack)
                    ? <span class="packs-tool packs-saved"><Glyph id={pack.id === 'route' ? 'route-planner' : 'star'} width={18} height={18} /></span>
                    : <DeleteButton name={pack.name} onDelete={() => { void packs.remove(pack.id); }} />}
                </li>
              ))}
            </ul>
            {usage !== null ? (
              <div class="packs-storage" data-tone={failed === 'full' ? 'warn' : undefined}>
                <progress aria-label="Storage used" max={quota ?? usage} value={usage} /><span>{megabytes(usage)}</span>
              </div>
            ) : null}
          </div>
        </details>
        {failed && !active ? (
          <button type="button" class="packs-tool" data-tone="warn" aria-label="Retry download" onClick={onRetry}><Glyph id="retry" width={20} height={20} /></button>
        ) : null}
        <span class="packs-size" data-stale={stale.value ? '' : undefined} data-tone={room ? undefined : 'warn'}>{bounds.value && bytes.value !== null ? megabytes(bytes.value) : ''}</span>
        <button type="button" class="packs-download" disabled={!bounds.value || !room || kept.value === bounds.value.join()} onClick={onDownload}>Download</button>
        <button type="button" class="packs-tool packs-close" aria-label="Close downloads" onClick={onClose}><Glyph id="close" width={13} height={13} /></button>
        {active ? <progress class="packs-bar" aria-hidden="true" max={Math.max(1, active.total)} value={active.done} /> : null}
      </section>
    </>
  );
}

export const createPackSession: PackPanelModule['createPackSession'] = deps => {
  const { map } = deps, host = deps.root.querySelector<HTMLElement>('#packs-host')!;
  const packs = createPacks({
    api: apiBaseUrl.replace(/\/+$/, ''), origin: window.location.origin, fetch: (input, init) => fetch(input, { priority: 'low', ...init } as RequestInit), caches, locks: navigator.locks, storage: navigator.storage,
    worker: wanted => wanted ? ensureWorker() : removeWorker(), off: switchedOff,
    awake: async () => { const lock = await navigator.wakeLock.request('screen'); return () => { void lock.release().catch(() => {}); }; }
  });
  /** `kept` is the frame the last press of Download took, so a second press on the same frame does nothing. */
  const bounds = signal<GeographicBounds | null>(null), bytes = signal<number | null>(null), stale = signal(false), kept = signal<string | null>(null), listOpen = signal(false);
  let open = false, estimating: AbortController | null = null, timer: ReturnType<typeof setTimeout> | undefined;
  const stopProgress = effect(() => {
    const { active, failed } = packs.state.value;
    // Whole percents: the rail redraws a hundred times a download.
    deps.progress(active ? active.total ? Math.floor(active.done / active.total * 100) / 100 : 0 : null, failed !== null && !active);
  });
  const saved = (): SavedPlaces => {
    const { saved: launches, recent } = deps.launches();
    let route: SavedPlaces['route'] = null;
    try { const kept = localStorage.getItem(ROUTE_KEY); route = kept ? decodeRoute(kept) : null; } catch { /* private mode */ }
    return { launches, recent, route };
  };
  const retry = () => { if (packs.state.value.failed) void packs.sync(saved()); };
  window.addEventListener('online', retry);

  let drawn: readonly Pack[] | null = null;
  const draw = () => {
    const list = packs.state.value.packs;
    if (!open) return;
    try {
      const source = map.getSource<maplibregl.GeoJSONSource>(SOURCE);
      if (source) { if (drawn !== list) source.setData(outline(list)); }
      else {
        map.addSource(SOURCE, { type: 'geojson', data: outline(list) });
        map.addLayer({ id: LAYER, type: 'line', source: SOURCE, paint: { 'line-color': getComputedStyle(deps.root).getPropertyValue('--av-accent').trim() || 'currentColor', 'line-width': 2, 'line-dasharray': [2, 1.5] } });
      }
      drawn = list;
    } catch { map.once('idle', draw); } // The style is still loading.
  };
  const measure = () => {
    estimating?.abort(); clearTimeout(timer);
    const frame = host.querySelector<HTMLElement>('.packs-frame'), next = frame ? frameBounds(map, frame) : null;
    if (next?.join() !== bounds.value?.join()) bounds.value = next;
    if (!next) { bytes.value = null; return; }
    // The last size stays, dimmed, until the new one is in.
    stale.value = true;
    const controller = estimating = new AbortController();
    timer = setTimeout(() => { packs.estimate(next, controller.signal).then(value => { if (!controller.signal.aborted) { bytes.value = value; stale.value = false; } }, () => {}); }, ESTIMATE_DELAY_MS);
  };
  const stopDrawing = effect(() => { void packs.state.value.packs; draw(); });

  function show(next: boolean): void {
    if (open === next) return;
    open = next;
    deps.opened(open);
    if (open) {
      render(<Panel packs={packs} bounds={bounds} bytes={bytes} stale={stale} kept={kept} listOpen={listOpen}
        onDownload={() => { const area = bounds.value; if (!area) return; kept.value = area.join(); void packs.add({ name: placeName(area, deps.launch), bounds: area }).then(() => packs.sync(saved())); }}
        onClose={() => show(false)} onRetry={() => { void packs.sync(saved()); }}
        onFly={pack => { const [west, south, east, north] = pack.bounds; map.fitBounds([[west, south], [east < west ? east + 360 : east, north]], { padding: 40, duration: 500 }); }} />, host);
      map.on('moveend', measure); map.on('style.load', draw);
      measure(); draw();
      host.querySelector<HTMLElement>('.packs-download')?.focus();
    } else {
      estimating?.abort(); clearTimeout(timer);
      map.off('moveend', measure); map.off('style.load', draw);
      if (map.getLayer(LAYER)) map.removeLayer(LAYER);
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
      drawn = null; listOpen.value = false;
      render(null, host);
      deps.root.querySelector<HTMLElement>('#packs-button')?.focus();
    }
  }
  map.once('remove', () => { stopDrawing(); stopProgress(); window.removeEventListener('online', retry); packs.dispose(); });
  return {
    toggle: () => show(!open),
    // The open list closes first.
    escape: () => { if (!open) return false; if (listOpen.value) listOpen.value = false; else show(false); return true; },
    sync: () => { void packs.sync(saved()); }
  };
};
