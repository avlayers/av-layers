import { localMs, nextDay, zoneDateKey } from '@av/client';
import { effect } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import type { PreviewStore } from '../stores/app-store';
import { Glyph } from '../ui/glyphs';
import './first-visit.css';

/** A flying area per browser zone. Unlisted zones keep the world view. */
const AREAS = `Europe/Zurich 46.69 7.86 Interlaken|Europe/Paris 45.9 6.13 Annecy|Europe/Berlin 47.55 10.4 Allgäu|Europe/Vienna 46.75 13.18 Greifenburg|Europe/Rome 45.79 11.73 Bassano
|Europe/Ljubljana 46.25 13.58 Tolmin|Europe/Madrid 42 .76 Àger|Europe/London 53.35 -1.81 Peak District|Europe/Dublin 53.05 -6.35 Wicklow|Europe/Lisbon 40.32 -7.61 Serra da Estrela
|Europe/Bucharest 45.45 25.55 Bucegi|Europe/Sofia 42.65 24.75 Sopot|Europe/Athens 39.3 22.9 Thessaly|Europe/Istanbul 36.55 29.13 Ölüdeniz|Asia/Yerevan 40.3 44.6 Armenia
|Asia/Tbilisi 42.47 44.47 Gudauri|Asia/Kolkata 32.05 76.7 Bir|Asia/Kathmandu 28.25 83.95 Pokhara
|Asia/Almaty 43.25 76.95 Almaty|Asia/Tokyo 35.4 138.6 Fuji|America/New_York 41.7 -74.4 New York|America/Chicago 35.2 -85.5 Chattanooga|America/Denver 39.75 -105.25 Colorado
|America/Phoenix 34.8 -111.8 Sedona|America/Los_Angeles 34.3 -118 California|America/Vancouver 50.3 -122.8 Pemberton|America/Edmonton 51.3 -117 Golden
|America/Mexico_City 19.2 -100.13 Valle de Bravo|America/Bogota 4.41 -76.15 Roldanillo|America/Lima -12.12 -77.05 Lima|America/Sao_Paulo -18.85 -41.95 Valadares
|America/Argentina/Buenos_Aires -30.97 -64.5 Córdoba|America/Santiago -33.4 -70.5 Santiago|Africa/Johannesburg -25.75 27.85 Magaliesberg
|Australia/Sydney -32.5 150.8 Hunter Valley|Australia/Melbourne -36.73 146.96 Bright|Australia/Brisbane -27.93 153 Canungra|Australia/Adelaide -34.9 138.7 Adelaide
|Australia/Perth -32 116.1 Perth|Australia/Hobart -42 147 Tasmania|Pacific/Auckland -44.7 169.1 Wānaka|Pacific/Honolulu 21.33 -157.7 Oʻahu`;

/** Zones that share a row's clock and country, or a neighbour's whose pilots fly there: `alias>row`. */
const ALIASES = `Asia/Calcutta>Asia/Kolkata|Asia/Katmandu>Asia/Kathmandu|America/Buenos_Aires>America/Argentina/Buenos_Aires
|America/Cordoba>America/Argentina/Buenos_Aires|America/Argentina/Cordoba>America/Argentina/Buenos_Aires
|America/Toronto>America/New_York|America/Detroit>America/New_York|America/Montreal>America/New_York
|America/Indiana/Indianapolis>America/New_York|America/Indianapolis>America/New_York
|America/Kentucky/Louisville>America/New_York|America/Louisville>America/New_York|America/Boise>America/Denver
|America/Tijuana>America/Los_Angeles|Australia/Canberra>Australia/Sydney|Australia/ACT>Australia/Sydney
|Europe/Amsterdam>Europe/Paris|Europe/Brussels>Europe/Paris|Europe/Luxembourg>Europe/Paris|Europe/Monaco>Europe/Paris
|Europe/Vaduz>Europe/Zurich|Europe/Busingen>Europe/Zurich|Europe/Copenhagen>Europe/Berlin|Europe/Prague>Europe/Vienna
|Europe/Bratislava>Europe/Vienna|Europe/Budapest>Europe/Vienna|Europe/Zagreb>Europe/Ljubljana|Europe/Andorra>Europe/Madrid
|Europe/Kiev>Europe/Bucharest|Europe/Kyiv>Europe/Bucharest|Europe/Chisinau>Europe/Bucharest`;

export type FirstVisitArea = NonNullable<ReturnType<typeof firstVisitArea>>;

/** A named example for the visitor’s clock, or null for the globe. */
export function firstVisitArea(zone: string) {
  const target = ALIASES.split('|').map(row => row.trim().split('>')).find(([alias]) => alias === zone)?.[1] ?? zone;
  const row = AREAS.split('|').find(line => line.startsWith(target + ' '));
  if (!row) return null;
  const [, y, x, ...words] = row.trim().split(' '), lat = Number(y), lon = Number(x), name = words.join(' ');
  return {
    zone: target, lat, lon, name,
    Example({ store }: { store: PreviewStore }) {
      const [closed, close] = useState(false);
      useEffect(() => {
        if (closed) return;
        return effect(() => {
          const center = store.view.forecast.value.mapCenter;
          if (store.view.point.value.open || center && (Math.abs(center.lat - lat) > 1e-5 || Math.abs(center.lng - lon) > 1e-5)) close(true);
        });
      }, [store, closed]);
      if (closed) return null;
      return (
        <button class="example-area rail-button glass" type="button" title="Dismiss example" aria-label="Dismiss example" aria-describedby="example-label" onClick={() => close(true)}>
          <span id="example-label">Example · {name}<Tomorrow store={store} /></span>
          <Glyph id="close" width={12} height={12} />
        </button>
      );
    }
  };
}

/** The actual frame can differ from the requested arrival. */
function Tomorrow({ store }: { store: PreviewStore }) {
  const { build, selectedFrame, timeZone } = store.view.forecast.value;
  const valid = build?.manifest.frames.find(frame => frame.id === selectedFrame)?.validTime;
  const [, refresh] = useState(0);
  const tomorrow = nextDay(zoneDateKey(Date.now(), timeZone));
  useEffect(() => {
    const timer = setTimeout(() => refresh(Date.now()), Math.max(1, localMs(tomorrow, 0, timeZone) - Date.now()));
    return () => clearTimeout(timer);
  }, [timeZone, tomorrow]);
  return valid && zoneDateKey(Date.parse(valid), timeZone) === tomorrow ? <strong><br />Tomorrow</strong> : null;
}
