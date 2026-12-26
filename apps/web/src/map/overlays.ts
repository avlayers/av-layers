/** Overlays of the map: name, icon and data source, for the picker and for the sign of missing data. */
import { lackOf, worstLack, type Reading } from '@av/feed';
import type { IconName } from '@av/tokens/icons';
import { isNow } from '../core/clock.ts';
import { viewFeed } from '../core/feed.ts';
import { isIn3d, OVERLAYS, S, type Overlay } from '../core/state.ts';
import { viewBox } from '../core/view.ts';
import { fieldAt, linesReading, windReading } from './fields.ts';
import { launchReadings } from './launches.ts';

interface OverlayInfo {
  readonly name: string;
  /** Label of its button. */
  readonly label: string;
  readonly icon: IconName;
  readonly from: () => readonly Reading<unknown>[];
  /** What helps if there are no data for a view of this size. */
  readonly hint?: string;
}
export const OVERLAY_INFO: Readonly<Record<Overlay, OverlayInfo>> = {
  launches: {
    name: 'Launches',
    label: 'Launches, checked against your limits',
    icon: 'pin',
    from: launchReadings
  },
  live: {
    name: 'Live',
    label: 'Wind measured right now',
    icon: 'live',
    from: () => (isNow() ? [viewFeed().stations(viewBox())] : [])
  },
  wind: { name: 'Wind', label: 'Wind at a height', icon: 'wind', from: () => [windReading()] },
  rain: {
    name: 'Rain',
    label: 'Rain and storms',
    icon: 'rain',
    from: () => [fieldAt('rain', S.t), fieldAt('storm', S.t)]
  },
  cloud: { name: 'Cloud', label: 'Cloud', icon: 'cloud', from: () => [fieldAt('cover', S.t)] },
  airspace: {
    name: 'Airspace',
    label: 'Airspace',
    icon: 'air',
    from: () => [viewFeed().airspace(viewBox())],
    hint: 'Zoom in for airspace'
  },
  meeting: {
    name: 'Convergence',
    label: 'Convergence: where two winds meet',
    icon: 'conv',
    from: () => [linesReading('meeting')]
  },
  pressure: { name: 'Pressure', label: 'Pressure lines', icon: 'iso', from: () => [linesReading('pressure')] }
};
/** Why an overlay is empty or incomplete: loading or not available. Null if it is complete. */
export const overlayLack = (id: Overlay): Reading<never> | null => worstLack(OVERLAY_INFO[id].from().map(lackOf));
const ONLY_FLAT: ReadonlySet<Overlay> = new Set(['live', 'meeting', 'pressure']);
/** The 3D view does not have all overlays. */
export const canDraw = (id: Overlay): boolean => !(isIn3d() && ONLY_FLAT.has(id));
/** The overlays in the picture. */
export const drawnOverlays = (): readonly Overlay[] => OVERLAYS.filter(id => S.map[id] && canDraw(id));
