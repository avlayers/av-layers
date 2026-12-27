/** The button back to the open place, with an arrow to it, while the place is outside of the picture. */
import { bearing, type Pos } from '@av/pilot';
import { Fab, Icon } from '@av/ui';
import { isIn3d, S } from '../core/state.ts';
import { isInView, viewNorth } from '../core/view.ts';
import { inSight } from '../map/camera.ts';

/** Whether a place is in the picture, or will be when the pane has its next height. */
const isSeen = (at: Pos): boolean => isInView(at) || (!isIn3d() && inSight(at));
export function Away() {
  const spot = S.site;
  if (!spot || S.naming || S.tall || S.fromLaunch || isSeen(spot.at)) return null;
  const turn = Math.round(bearing([S.map.x, S.map.y], spot.at) + viewNorth());
  return (
    <Fab act={`open:${spot.id}`} label={`Back to ${spot.name}`}>
      <span class="direction" style={{ '--turn': `${turn}deg` }}>
        <Icon id="pointer" bold />
      </span>
    </Fab>
  );
}
