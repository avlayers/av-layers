import type { ApiClient } from '@av/client';
import { starMapCause } from '@av/contracts/wind-data';
import { computed, effect } from '@preact/signals';
import type { Map } from 'maplibre-gl';
import type { PreviewStore } from '../../stores/app-store';
import { STAR_MARKS } from '../controls/field-overlays';
import { glyphElement } from '../../ui/glyphs';
import type { NumericReadout } from './lift-map-overlay';
import './star-marks.css';

interface Mark { x: number; y: number; cell: NonNullable<NumericReadout['hazardCell']> }

/** A sparse lattice of primary causes over the committed Stars picture. Stripes stay on with every switch off. */
export function followStarMarks(map: Map, view: PreviewStore['view'], read: (lat: number, lon: number) => NumericReadout | null, api: Pick<ApiClient, 'samples'>): () => void {
  const selection = computed(() => {
    const { displayed, quality, viewLoading } = view.overlay.value;
    if (displayed?.layer !== 'star-rating' || quality !== 'detail' || viewLoading) return null;
    const forecast = view.forecast.value, intent = view.intent.value;
    return !forecast.pendingModel && !forecast.expired && displayed.build === forecast.build && displayed.frame === forecast.selectedFrame
      && intent.liftVisible && !intent.ridge && !intent.peeking && intent.opacity > 0 ? displayed : null;
  });
  const enabled = computed(() => {
    const intent = view.intent.value;
    return STAR_MARKS.reduce((bits, mark) => intent[mark.id] ? bits | (1 << mark.cause) : bits, 0);
  });
  return effect(() => {
    const shown = selection.value, mask = enabled.value;
    if (!shown || !mask) return;
    const { build, frame } = shown, container = map.getContainer();
    const layer = document.createElement('div');
    layer.className = 'star-marks';
    layer.setAttribute('aria-hidden', 'true');
    let timer: ReturnType<typeof setTimeout>, request: AbortController | undefined;
    const clear = () => {
      clearTimeout(timer);
      request?.abort();
      layer.remove();
      layer.replaceChildren();
    };
    const add = ({ x, y }: Mark, cause: number) => {
      if (!(mask & (1 << cause))) return;
      const glyph = STAR_MARKS.find(mark => mark.cause === cause)?.glyph;
      if (!glyph) return;
      const spot = document.createElement('span');
      spot.className = 'readout-hazard';
      spot.dataset.cause = glyph;
      spot.style.transform = `translate(${x}px,${y}px)`;
      spot.append(glyphElement(document, glyph, { width: 16, height: 16 }));
      layer.append(spot);
      if (!layer.isConnected) container.append(layer);
    };
    const paint = () => {
      const { clientWidth: w, clientHeight: h } = container;
      if (!w || !h || map.isMoving() || build.expiresAtMs <= Date.now()) return;
      const inset = Math.min(32, w / 8), nx = Math.min(6, Math.ceil(w / 170)), ny = Math.min(4, Math.ceil(h / 150));
      const seen = new Set<string>(), missing: Mark[] = [];
      for (let row = 0; row < ny; row++) for (let col = 0; col < nx; col++) {
        const x = Math.round(inset + (col + 0.5) * (w - 2 * inset) / nx), y = Math.round((row + 0.5) * h / ny);
        const { lat, lng } = map.unproject([x, y]), hit = read(lat, lng);
        if (hit?.build !== build || hit.frame !== frame || hit.coarse || !hit.hazardCell || seen.has(hit.hazardCell.key)) continue;
        const cell = hit.hazardCell;
        seen.add(cell.key);
        if (cell.cause) add({ x, y, cell }, cell.cause);
        else if (import.meta.env.DEV) missing.push({ x, y, cell });
      }
      // Local review of production runs that predate tile causes. One bounded batch at rest, never shipped.
      if (import.meta.env.DEV && import.meta.env.VITE_STAR_REVIEW === 'true' && missing.length && !build.fromDevice && build.manifest.layers.includes('star-rating-reason')) {
        request = new AbortController();
        const { signal } = request;
        void api.samples(build, { points: missing.map(({ cell: { lat, lon } }) => ({ lat, lon })), frames: [frame],
          layers: ['star-rating', 'star-rating-reason'], signal, priority: 'background' }).then(({ points }) => {
          if (signal.aborted || build.expiresAtMs <= Date.now()) return;
          for (const { sample, index } of points) {
            const layers = sample.frames.find(f => f.id === frame)?.layers, reason = layers?.['star-rating-reason'];
            if (layers?.['star-rating']?.status === 'hazard' && reason?.status === 'valid' && reason.value != null && missing[index]) {
              add(missing[index], starMapCause(reason.value));
            }
          }
        }, () => undefined);
      }
    };
    const settle = () => { clear(); timer = setTimeout(paint, 180); };
    map.on('movestart', clear);
    map.on('moveend', settle);
    settle();
    return () => { clear(); map.off('movestart', clear); map.off('moveend', settle); };
  });
}
