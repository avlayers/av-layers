/** The open place has left the screen: an arrow points to it, one tap goes back. */
import { edges } from '@av/map';
import { Fab, Svg } from '@av/ui';
import { S } from '../core/state.ts';
import { inSight } from '../map/camera.ts';
import { mapStage } from '../map/MapView.tsx';

/** Closer to the edge than this only half of the mark shows, px. */
const RIM = 6;
export function Away() {
  const spot = S.site;
  const stage = mapStage();
  if (!spot || !stage || S.naming || S.tall || inSight(spot.at)) return null;
  const [x, y] = stage.at(...spot.at);
  const [w, h] = edges(stage.size);
  if (x > RIM && x < w - RIM && y > RIM && y < h - RIM) return null;
  const turn = Math.round((Math.atan2(y - h / 2, x - w / 2) * 180) / Math.PI + 90);
  return (
    <Fab act={`open:${spot.id}`} label={`Back to ${spot.name}`}>
      <Svg
        of={`<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round"><path transform="rotate(${turn} 12 12)" d="M12 19.500V5M5.500 11L12 4.500 18.500 11"/></svg>`}
      />
    </Fab>
  );
}
