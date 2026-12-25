/** The glide on the map: its reach, start and goal to drag, and every landing field with what you arrive with. */
import { valueOf, type Landing } from '@av/feed';
import type { MapDrag } from '@av/map';
import { distance, signed, type GlideMap, type Pos } from '@av/pilot';
import { iconSvg } from '@av/ui';
import { render } from '../core/frames.ts';
import { S } from '../core/state.ts';
import { U } from '../core/world.ts';
import { tool, type Extra } from '../map/tools.ts';
import { glideGoal, lineTo, lineTone, reachNow, setDragged } from './model.ts';
import { drawReach } from './reach/index.ts';
import { fieldNear, fieldsAround, glideStart } from './start.ts';

const setGoal = (at: Pos): void => {
  S.glide.goal = at;
};
/* the goal stays where it is while the start moves away from its launch */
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

/** From this scale on fields say what you arrive with, pixels per unit. */
const NUMBERS_FROM = 1.1;
/** A goal this close to a field is that field, m. */
const SAME_M = 60;
function fieldMark({ at, name }: Landing, i: number, map: GlideMap, goal: Pos | null): readonly Extra[] {
  const line = lineTo(map, at);
  if (!line) return [];
  const isGoal = goal !== null && distance(at, goal) < SAME_M;
  const { altitude, height } = U();
  const plain = (metres: number): string => height(metres).replace(',', '');
  const hasNumber = line.ok && !isGoal && S.map.k > NUMBERS_FROM;
  return [
    {
      id: `field-${i}`,
      at,
      kind: isGoal ? 'goal' : 'landing',
      art: iconSvg('flag', lineTone(line) === 'no' ? 16 : 17, 2.5),
      act: `glide-to:${at.join()}`,
      ...(hasNumber ? { label: signed(line.arrive, plain) } : {}),
      name: `${name}, ${line.ok ? `arrive ${altitude(line.arrive)} above ground` : 'out of reach'}`
    }
  ];
}
function startMark(): readonly Extra[] {
  const start = glideStart();
  /* a launch has its own mark */
  if (!start || start.spot) return [];
  const art = iconSvg('glide', 20, 2.3);
  return [{ id: 'glide-start', at: start.at, kind: 'turn', art, act: null, name: 'Start of the glide' }];
}
function goalMark(): readonly Extra[] {
  const at = S.glide.goal;
  if (!at || at !== glideGoal() || fieldNear(at)) return [];
  return [
    { id: 'glide-goal', at, kind: 'goal', art: iconSvg('pin', 18, 2.4), act: null, name: 'Where you want to arrive' }
  ];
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
