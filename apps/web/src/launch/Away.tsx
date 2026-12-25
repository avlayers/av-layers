/** The button back to the open place, with an arrow to it, while the place is outside of the map. */
import { edges } from '@av/map';
import { Fab, Icon } from '@av/ui';
import { S } from '../core/state.ts';
import { inSight } from '../map/camera.ts';
import { mapStage } from '../map/MapView.tsx';

/** A mark counts as visible at this distance from the edge, px. */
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
      <span class="direction" style={{ '--turn': `${turn}deg` }}>
        <Icon id="pointer" bold />
      </span>
    </Fab>
  );
}
