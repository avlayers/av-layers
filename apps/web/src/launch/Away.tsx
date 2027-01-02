/** The button back to the open place, with an arrow to it, while the place is outside of the picture. */
import { bearing, type Pos } from '@av/pilot';
import { isIn3d, isInView, S, viewNorth } from '@av/state/view';
import { Fab, Icon } from '@av/ui';
import { inSight } from '../map/camera.ts';
import { paneIcons } from '@av/tokens/pane-icons';

/** Whether a place is in the picture, or will be when the pane has its next height. */
const isSeen = (at: Pos): boolean => isInView(at) || (!isIn3d() && inSight(at));
export function Away() {
  const spot = S.site;
  if (!spot || S.nameDraft || S.tall || S.fromLaunch || isSeen(spot.at)) return null;
  const turn = Math.round(bearing([S.map.x, S.map.y], spot.at) + viewNorth());
  return (
    <Fab act={`open:${spot.id}`} label={`Back to ${spot.name}`}>
      <span class="direction" style={{ '--turn': `${turn}deg` }}>
        <Icon id={paneIcons.pointer} bold />
      </span>
    </Fab>
  );
}
