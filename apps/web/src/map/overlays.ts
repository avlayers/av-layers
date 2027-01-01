/** Overlays of the map: name, icon and data source, for the picker and for the sign of missing data. */
import { LOADING, lackOf, worstLack, type Reading } from '@av/feed';
import { isIn3d, OVERLAYS, S, viewBox, viewFeed, type Overlay } from '@av/state';
import type { IconName } from '@av/tokens/icons';
import { isMapHidden } from '../parts/pane/index.ts';
import { fieldAt, linesReading, windReading } from './fields.ts';
import { launchReadings } from './launches.ts';
import { onDemand } from './overlay.ts';
import { mapHour } from './tools.ts';

interface OverlayInfo {
  readonly name: string;
  /** Label of its button. */
  readonly label: string;
  readonly icon: IconName;
  /** Its data at an hour. */
  readonly from: (t: number) => readonly Reading<unknown>[];
  /** What helps if there are no data for a view of this size. */
  readonly hint?: string;
}
export const OVERLAY_INFO: Readonly<Record<Overlay, OverlayInfo>> = {
  launches: {
    name: 'Launches',
    label: 'Launches with verdict',
    icon: 'pin',
    from: launchReadings
  },
  wind: { name: 'Wind', label: 'Wind aloft', icon: 'wind', from: t => [windReading(t)] },
  rain: {
    name: 'Rain',
    label: 'Rain and thunderstorms',
    icon: 'rain',
    from: t => [fieldAt('rain', t), fieldAt('storm', t)]
  },
  cloud: { name: 'Clouds', label: 'Clouds', icon: 'cloud', from: t => [fieldAt('cover', t)] },
  airspace: {
    name: 'Airspace',
    label: 'Airspace',
    icon: 'air',
    from: () => {
      const zones = viewFeed().airspace(viewBox());
      return isIn3d() || onDemand.value ? [zones] : [zones, LOADING];
    },
    hint: 'Zoom in for airspace'
  },
  meeting: {
    name: 'Convergence',
    label: 'Convergence lines, beta',
    icon: 'conv',
    from: t => [linesReading('meeting', t)]
  },
  pressure: { name: 'Isobars', label: 'Isobars, MSL pressure', icon: 'iso', from: t => [linesReading('pressure', t)] }
};
/** Why an active overlay is empty or incomplete: loading or not available. Null if it is complete or not drawn. */
export const overlayLack = (id: Overlay): Reading<never> | null =>
  S.map[id] && canDraw(id) && !isMapHidden() ? worstLack(OVERLAY_INFO[id].from(mapHour()).map(lackOf)) : null;
const ONLY_FLAT: ReadonlySet<Overlay> = new Set(['meeting', 'pressure']);
/** The 3D view does not have all overlays. */
export const canDraw = (id: Overlay): boolean => !(isIn3d() && ONLY_FLAT.has(id));
/** The overlays in the picture. */
export const drawnOverlays = (): readonly Overlay[] =>
  isMapHidden() ? [] : OVERLAYS.filter(id => S.map[id] && canDraw(id));
