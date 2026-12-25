/** The glide on the map: its reach, its start and goal, and landing fields with the arrival height. */
import { valueOf, type Landing } from '@av/feed';
import type { MapDrag } from '@av/map';
import { distance, signed, type GlideMap, type Pos } from '@av/pilot';
import { iconSvg } from '@av/ui';
import { format } from '../core/format.ts';
import { render } from '../core/frames.ts';
import { S } from '../core/state.ts';
import { tool, type Extra } from '../map/tools.ts';
import { glideGoal, lineTo, reachNow, setDragged } from './model.ts';
import { drawReach } from './reach/index.ts';
import { fieldNear, fieldsAround, glideStart } from './start.ts';

const setGoal = (at: Pos): void => {
  S.glide.goal = at;
};
/* the goal stays in place while the start is moved */
const dragStart: MapDrag = {
  move(at) {
    if (S.glide.from.kind !== 'spot') S.glide.goal ??= glideGoal();
    S.glide.from = { kind: 'spot', at };
    setDragged(true);
    render();
  },
  end() {
    setDragged(false);
    render();
  }
};
const dragGoal: MapDrag = {
  move(at) {
    setGoal(at);
    render();
  }
};

/** Fields have their arrival height from this scale on, px per unit. */
const NUMBERS_FROM = 1.1;
/** A goal this close to a field is that field, m. */
const SAME_M = 60;
function fieldMark({ at, name }: Landing, i: number, map: GlideMap, goal: Pos | null): readonly Extra[] {
  const line = lineTo(map, at);
  if (!line) return [];
  const isGoal = goal !== null && distance(at, goal) < SAME_M;
  const { altitude, height } = format();
  const plain = (metres: number): string => height(metres).replace(',', '');
  const hasNumber = line.ok && !isGoal && S.map.k > NUMBERS_FROM;
  return [
    {
      id: `field-${i}`,
      at,
      kind: isGoal ? 'goal' : 'landing',
      art: iconSvg('flag', 'sm'),
      act: `glide-to:${at.join()}`,
      ...(hasNumber ? { label: signed(line.arrivalHeight, plain) } : {}),
      name: `${name}, ${line.ok ? `arrive ${altitude(line.arrivalHeight)} above ground` : 'out of reach'}`
    }
  ];
}
function startMark(): readonly Extra[] {
  const start = glideStart();
  /* a launch has its own mark */
  if (!start || start.spot) return [];
  const art = iconSvg('glide');
  return [{ id: 'glide-start', at: start.at, kind: 'turn', art, act: null, name: 'Start of the glide' }];
}
function goalMark(): readonly Extra[] {
  const at = S.glide.goal;
  if (!at || at !== glideGoal() || fieldNear(at)) return [];
  return [{ id: 'glide-goal', at, kind: 'goal', art: iconSvg('pin', 'sm'), act: null, name: 'Goal' }];
}

tool('glide', {
  tap: setGoal,
  hold: setGoal,
  picks: true,
  take(mark) {
    const spot = glideStart()?.spot;
    if (mark === 'glide-start' || (spot && mark === spot.id)) return dragStart;
    return mark === 'glide-goal' ? dragGoal : null;
  },
  under: drawReach,
  marks() {
    const map = reachNow();
    const goal = glideGoal();
    const fields = map ? (valueOf(fieldsAround()) ?? []) : [];
    return [...startMark(), ...fields.flatMap((field, i) => fieldMark(field, i, map!, goal)), ...goalMark()];
  }
});
