/** The glide on the map: its reach, its start and its goal. */
import { type MapDrag } from '@av/map';
import { format, render, S } from '@av/state';
import { dragGlide, glideGoal, glideNow, glideStart, releaseGlide, setGlideGoal } from '@av/state/glide';
import { iconSvg } from '@av/ui';
import { dragWing, wingMark } from '../map/ride.ts';
import { tool, type Extra } from '../map/tools.ts';
import { drawReach, writeHeights } from './reach/index.ts';
import { heightOf, ride, wingOn } from './wing.ts';

function drag(end: 'start' | 'goal'): MapDrag {
  return {
    move(at) {
      dragGlide(end, at);
      render();
    },
    end() {
      releaseGlide();
      render();
    }
  };
}
const dragStart = drag('start');
const dragGoal = drag('goal');

function startMark(): readonly Extra[] {
  const start = glideStart();
  /* a launch has its own mark */
  if (!start || (start.spot?.kind === 'launch' && S.map.launches)) return [];
  const art = iconSvg('glide');
  return [{ id: 'glide-start', at: start.at, kind: 'turn', art, act: null, name: 'Start of the glide' }];
}
function goalMark(): readonly Extra[] {
  const at = S.glide.goal;
  if (!at || at !== glideGoal()) return [];
  return [{ id: 'glide-goal', at, kind: 'goal', art: iconSvg('pin', 'sm'), act: 'glide-goal', name: 'Goal' }];
}
function wingMarks(): readonly Extra[] {
  const line = glideNow()?.line;
  if (!line?.hasWind || S.glide.along === null) return [];
  const here = wingOn(line);
  const label = `+${format().rise(heightOf(here))}`;
  return [wingMark({ at: here.at, label, act: 'glide-rest' }, `${label} AGL`)];
}

tool('glide', {
  tap: setGlideGoal,
  keeps: () => [S.glide.from?.at, S.glide.goal].filter(at => at != null),
  offer: { icon: 'pin', label: 'Set as goal', take: setGlideGoal },
  take(mark) {
    const spot = glideStart()?.spot;
    const line = mark === 'wing' ? glideNow()?.line : null;
    if (line) return dragWing(line.path, ride);
    if (mark === 'glide-start' || (spot && mark === spot.id)) return dragStart;
    return mark === 'glide-goal' ? dragGoal : null;
  },
  under: drawReach,
  over: writeHeights,
  marks: () => [...startMark(), ...goalMark(), ...wingMarks()]
});
