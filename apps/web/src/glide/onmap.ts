/** The glide on the map: its reach, its start and its goal. */
import type { MapDrag } from '@av/map';
import type { Pos } from '@av/pilot';
import { iconSvg } from '@av/ui';
import { render } from '../core/frames.ts';
import { S } from '../core/state.ts';
import { tool, type Extra } from '../map/tools.ts';
import { drawReach, writeHeights } from './reach/index.ts';
import { glideGoal, setDragged } from './search.ts';
import { glideStart } from './start.ts';

const setGoal = (at: Pos): void => {
  S.glide.goal = at;
};
function release(): void {
  setDragged(null);
  render();
}
const dragStart: MapDrag = {
  move(at) {
    S.glide.from = { at, spot: null };
    setDragged('start');
    render();
  },
  end: release
};
const dragGoal: MapDrag = {
  move(at) {
    setGoal(at);
    setDragged('goal');
    render();
  },
  end: release
};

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
  return [{ id: 'glide-goal', at, kind: 'goal', art: iconSvg('pin', 'sm'), act: null, name: 'Goal' }];
}

tool('glide', {
  tap: setGoal,
  offer: { icon: 'pin', label: 'Set as goal', take: setGoal },
  take(mark) {
    const spot = glideStart()?.spot;
    if (mark === 'glide-start' || (spot && mark === spot.id)) return dragStart;
    return mark === 'glide-goal' ? dragGoal : null;
  },
  under: drawReach,
  over: writeHeights,
  marks: () => [...startMark(), ...goalMark()]
});
