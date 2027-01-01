/** The host element for the map. */
import { useEffect, useRef } from 'preact/hooks';
import { isDarkMap } from '../paint/look.ts';
import { mountMap } from './stage.ts';

export function MapView() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) mountMap(ref.current);
  }, []);
  return <div class="map" data-look={isDarkMap() ? 'dark' : 'light'} ref={ref} />;
}
