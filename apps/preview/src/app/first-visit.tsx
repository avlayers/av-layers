import { homeOf } from '@av/versions/homes';
import { localMs, nextDay, zoneDateKey } from '@av/client';
import { effect } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import type { PreviewView } from '../stores/app-store';
import { Glyph } from '../ui/glyphs';
import './first-visit.css';

export type FirstVisitArea = NonNullable<ReturnType<typeof firstVisitArea>>;

/** A named example for the visitor’s clock, or null for the globe. */
export function firstVisitArea(zone: string) {
  const area = homeOf(zone);
  if (!area) return null;
  const { lat, lon, name } = area;
  return {
    ...area,
    Example({ view }: { readonly view: Pick<PreviewView, 'forecast' | 'point'> }) {
      const [closed, close] = useState(false);
      useEffect(() => {
        if (closed) return;
        return effect(() => {
          const center = view.forecast.value.mapCenter;
          if (view.point.value.open || center && (Math.abs(center.lat - lat) > 1e-5 || Math.abs(center.lng - lon) > 1e-5)) close(true);
        });
      }, [view, closed]);
      if (closed) return null;
      return (
        <button class="example-area rail-button glass" type="button" title="Dismiss example" aria-label="Dismiss example" aria-describedby="example-label" onClick={() => close(true)}>
          <span id="example-label">Example · {name}<Tomorrow forecast={view.forecast} /></span>
          <Glyph id="close" width={12} height={12} />
        </button>
      );
    }
  };
}

/** The actual frame can differ from the requested arrival. */
function Tomorrow({ forecast }: { readonly forecast: PreviewView['forecast'] }) {
  const { build, selectedFrame, timeZone } = forecast.value;
  const valid = build?.manifest.frames.find(frame => frame.id === selectedFrame)?.validTime;
  const [, refresh] = useState(0);
  const tomorrow = nextDay(zoneDateKey(Date.now(), timeZone));
  useEffect(() => {
    const timer = setTimeout(() => refresh(Date.now()), Math.max(1, localMs(tomorrow, 0, timeZone) - Date.now()));
    return () => clearTimeout(timer);
  }, [timeZone, tomorrow]);
  return valid && zoneDateKey(Date.parse(valid), timeZone) === tomorrow ? <strong><br />Tomorrow</strong> : null;
}
