/** What lies on top of the map: its name, its sign, and the answers it is drawn from. One row each; the picker and the sign for what is missing use it. */
import { lackOf, worstLack, type Reading } from '@av/feed';
import type { IconName } from '@av/tokens/icons';
import { OVERLAYS, S, type Overlay } from '../core/state.ts';
import { feed, isNow, viewBox } from '../core/world.ts';
import { fieldAt, linesReading, windReading } from './fields.ts';

interface OverlayInfo {
  readonly name: string;
  /** What its button reads. */
  readonly say: string;
  readonly icon: IconName;
  readonly from: () => readonly Reading<unknown>[];
}
export const OVERLAY_INFO: Readonly<Record<Overlay, OverlayInfo>> = {
  launches: {
    name: 'Launches',
    say: 'Launches, checked against your limits',
    icon: 'pin',
    from: () => [feed().launches(viewBox())]
  },
  live: {
    name: 'Live',
    say: 'Wind measured right now',
    icon: 'live',
    from: () => (isNow() ? [feed().stations(viewBox())] : [])
  },
  wind: { name: 'Wind', say: 'Wind at a height', icon: 'wind', from: () => [windReading()] },
  rain: {
    name: 'Rain',
    say: 'Rain and storms',
    icon: 'rain',
    from: () => [fieldAt('rain', S.t), fieldAt('storm', S.t)]
  },
  cloud: { name: 'Cloud', say: 'Cloud', icon: 'cloud', from: () => [fieldAt('cover', S.t)] },
  airspace: { name: 'Airspace', say: 'Airspace', icon: 'air', from: () => [feed().airspace(viewBox())] },
  meeting: {
    name: 'Lift lines',
    say: 'Convergence: where two winds meet',
    icon: 'conv',
    from: () => [linesReading('meeting')]
  },
  pressure: { name: 'Pressure', say: 'Pressure lines', icon: 'iso', from: () => [linesReading('pressure')] }
};
/** Why an overlay shows nothing, or not everything: on its way, or not to be had. null while all of it is there. */
export const overlayLack = (id: Overlay): Reading<never> | null => worstLack(OVERLAY_INFO[id].from().map(lackOf));
/** What is switched on and does not come, or not all of it: without a sign the map would look as if there were none. */
export const missingOverlays = (): readonly Overlay[] =>
  OVERLAYS.filter(id => S.map[id] && overlayLack(id)?.state === 'blank');
