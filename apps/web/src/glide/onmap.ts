/** The glide on the map: its reach, its start and its goal. */
import type { MapDrag } from '@av/map';
import { metresTo, type Glide, type Pos } from '@av/pilot';
import { iconSvg } from '@av/ui';
import { format } from '../core/format.ts';
import { render } from '../core/frames.ts';
import { assign, S } from '../core/state.ts';
import { tool, type Extra } from '../map/tools.ts';
import { WING_MARK } from '../paint/wing.ts';
import { glideNow } from './model.ts';
import { drawReach, writeHeights } from './reach/index.ts';
import { glideGoal, setDragged } from './search.ts';
import { glideStart } from './start.ts';
import { heightOf, moveWing, wingOn } from './wing.ts';

function setGoal(at: Pos): void {
  assign(S.glide, { goal: at, along: null });
}
function release(): void {
  setDragged(null);
  render();
}
const dragStart: MapDrag = {
  move(at) {
    assign(S.glide, { from: { at, spot: null }, along: null });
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
  return [{ id: 'glide-goal', at, kind: 'goal', art: iconSvg('pin', 'sm'), act: `here:${at.join()}`, name: 'Goal' }];
}
/** Places on the path that are this close together are equally near to a finger, px. */
const EQUAL = 16;
const dragWing = (line: Glide): MapDrag => ({
  move(to) {
    moveWing(metresTo(line.path, to, { metres: S.glide.along ?? 0, within: EQUAL / S.map.k }));
  },
  end: render
});
/** Where the wing was moved to. */
function wingMark(): readonly Extra[] {
  const line = glideNow()?.line;
  if (!line || S.glide.along === null) return [];
  const here = wingOn(line);
  const label = `+${format().rise(heightOf(here))}`;
  const name = `Position, ${label} AGL`;
  return [{ id: 'wing', at: here.at, kind: 'wing', art: WING_MARK, label, act: 'glide-rest', name }];
}

tool('glide', {
  tap: setGoal,
  keeps: () => [S.glide.from?.at, S.glide.goal].filter(at => at != null),
  offer: { icon: 'pin', label: 'Set as goal', take: setGoal },
  take(mark) {
    const spot = glideStart()?.spot;
    const line = mark === 'wing' ? glideNow()?.line : null;
    if (line) return dragWing(line);
    if (mark === 'glide-start' || (spot && mark === spot.id)) return dragStart;
    return mark === 'glide-goal' ? dragGoal : null;
  },
  under: drawReach,
  over: writeHeights,
  marks: () => [...startMark(), ...goalMark(), ...wingMark()]
});
