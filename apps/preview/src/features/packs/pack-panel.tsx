import { effect, signal } from '@preact/signals';
import { render } from 'preact';
import type { GeographicBounds } from '@av/contracts/geometry';
import type { PackPanelModule, PackSessionDeps } from '../../app/pack-wiring';
import { apiBaseUrl } from '../../app/services';
import { Glyph } from '../../ui/glyphs';
import type { maplibregl } from '../map/map-controller';
import type { Pack } from './pack-store';
import { createPacks, type Packs } from './packs';
import './packs.css';

/** The longest side of a pack; past it the frame goes quiet and Download is off. */
const MAX_SIDE_KM = 250, KM_PER_DEGREE = 111.2;
/** How long the map rests before the frame's size is asked for. */
const ESTIMATE_DELAY_MS = 350;
const SOURCE = 'av-packs', LAYER = 'av-packs-outline';

const megabytes = (bytes: number): string => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
const wrap = (lon: number): number => ((lon + 180) % 360 + 360) % 360 - 180;

/** The frame's geographic box, or null when it is wider than a pack may be. */
function frameBounds(map: maplibregl.Map, frame: HTMLElement): GeographicBounds | null {
  const box = frame.getBoundingClientRect(), origin = map.getContainer().getBoundingClientRect();
  const corners = ([[box.left, box.top], [box.right, box.top], [box.right, box.bottom], [box.left, box.bottom]] as const).map(([x, y]) => map.unproject([x - origin.left, y - origin.top]));
  const lons = corners.map(corner => corner.lng), lats = corners.map(corner => corner.lat);
  const west = Math.min(...lons), east = Math.max(...lons), south = Math.max(-85, Math.min(...lats)), north = Math.min(85, Math.max(...lats));
  const side = Math.max(north - south, (east - west) * Math.cos((south + north) / 2 * Math.PI / 180)) * KM_PER_DEGREE;
  return box.width < 1 || !(side > 0) || side > MAX_SIDE_KM ? null : [wrap(west), south, wrap(east), north];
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

function Panel({ packs, bounds, bytes, listOpen, onDownload, onClose, onFly }: {
  packs: Packs; bounds: { value: GeographicBounds | null }; bytes: { value: number | null }; listOpen: { value: boolean };
  onDownload(): void; onClose(): void; onFly(pack: Pack): void;
}) {
  const { packs: held, active, failed, usage, quota } = packs.state.value;
  return (
    <>
      <div class="packs-frame" data-off={bounds.value ? undefined : ''} />
      <section class="packs-sheet glass" aria-label="Downloads">
        <details class="packs-menu" open={listOpen.value} onToggle={event => { listOpen.value = (event.currentTarget as HTMLDetailsElement).open; }}>
          <summary class="packs-tool" aria-label="Downloaded areas" data-tone={failed ? 'warn' : undefined}>
            <Glyph id="field" width={20} height={20} /><span class="packs-count">{held.length}</span>
          </summary>
          <div class="packs-pop">
            <ul class="packs-list">
              {held.map(pack => (
                <li key={pack.id}>
                  <button type="button" class="packs-name" onClick={() => onFly(pack)}>{pack.name}</button>
                  {active?.id === pack.id ? <progress class="packs-progress" aria-label="Downloading" max={Math.max(1, active.total)} value={active.done} /> : null}
                  <button type="button" class="packs-tool" aria-label={`Delete ${pack.name}`} onClick={() => { void packs.remove(pack.id); }}><Glyph id="trash" width={18} height={18} /></button>
                </li>
              ))}
            </ul>
            {failed && !active ? <button type="button" class="packs-retry" onClick={() => { void packs.sync().catch(() => {}); }}>Retry</button> : null}
            {usage !== null ? (
              <div class="packs-storage" data-tone={failed === 'full' ? 'warn' : undefined}>
                <progress aria-label="Storage used" max={quota ?? usage} value={usage} /><span>{megabytes(usage)}</span>
              </div>
            ) : null}
          </div>
        </details>
        <span class="packs-size" aria-live="polite">{bounds.value && bytes.value !== null ? megabytes(bytes.value) : ''}</span>
        <button type="button" class="packs-download" disabled={!bounds.value} onClick={onDownload}>Download</button>
        <button type="button" class="packs-tool" aria-label="Close downloads" onClick={onClose}><Glyph id="close" width={13} height={13} /></button>
        {active ? <progress class="packs-bar" aria-label="Downloading" max={Math.max(1, active.total)} value={active.done} /> : null}
      </section>
    </>
  );
}

export const createPackSession: PackPanelModule['createPackSession'] = deps => {
  const { map } = deps, host = deps.root.querySelector<HTMLElement>('#packs-host')!;
  const packs = createPacks({ api: apiBaseUrl.replace(/\/+$/, ''), origin: window.location.origin, fetch: (input, init) => fetch(input, init), caches, locks: navigator.locks, storage: navigator.storage });
  const bounds = signal<GeographicBounds | null>(null), bytes = signal<number | null>(null), listOpen = signal(false);
  let open = false, estimating: AbortController | null = null, timer: ReturnType<typeof setTimeout> | undefined;
  effect(() => { const active = packs.state.value.active; deps.progress(active ? active.total ? active.done / active.total : 0 : null); });

  const draw = () => {
    if (!open || !map.isStyleLoaded()) return;
    const source = map.getSource<maplibregl.GeoJSONSource>(SOURCE), data = outline(packs.state.value.packs);
    if (source) source.setData(data);
    else {
      map.addSource(SOURCE, { type: 'geojson', data });
      map.addLayer({ id: LAYER, type: 'line', source: SOURCE, paint: { 'line-color': '#1f6feb', 'line-width': 2, 'line-dasharray': [2, 1.5] } });
    }
  };
  const measure = () => {
    estimating?.abort(); clearTimeout(timer);
    const frame = host.querySelector<HTMLElement>('.packs-frame'), next = frame ? frameBounds(map, frame) : null;
    bounds.value = next; bytes.value = null;
    if (!next) return;
    const controller = estimating = new AbortController();
    timer = setTimeout(() => { packs.estimate(next, controller.signal).then(value => { if (!controller.signal.aborted) bytes.value = value; }, () => {}); }, ESTIMATE_DELAY_MS);
  };
  const stopDrawing = effect(() => { void packs.state.value.packs; draw(); });

  function show(next: boolean): void {
    if (open === next) return;
    open = next;
    deps.opened(open);
    if (open) {
      render(<Panel packs={packs} bounds={bounds} bytes={bytes} listOpen={listOpen}
        onDownload={() => { const area = bounds.value; if (area) void packs.add({ name: placeName(area, deps.launch), bounds: area }).catch(() => {}); }}
        onClose={() => show(false)}
        onFly={pack => { const [west, south, east, north] = pack.bounds; map.fitBounds([[west, south], [east < west ? east + 360 : east, north]], { padding: 40, duration: 500 }); }} />, host);
      map.on('move', measure); map.on('style.load', draw);
      measure(); draw();
    } else {
      estimating?.abort(); clearTimeout(timer);
      map.off('move', measure); map.off('style.load', draw);
      if (map.getLayer(LAYER)) map.removeLayer(LAYER);
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
      render(null, host);
      deps.root.querySelector<HTMLElement>('#packs-button')?.focus();
    }
  }
  map.once('remove', () => { stopDrawing(); packs.dispose(); });
  return {
    toggle: () => show(!open),
    escape: () => { if (!open) return false; show(false); return true; },
    sync: () => { void packs.sync().catch(() => {}); }
  };
};
