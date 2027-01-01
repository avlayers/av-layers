/** Undo steps and the notification that refers to the latest step. */
import { update, isSameLine, S, type RouteStep } from '@av/state';

const MAX_UNDO = 30;
export const UNDO = 'route-undo';

export function lineNow() {
  const { points, along, given, controlled } = S.route;
  return { points, along, given, controlled };
}
function timingNow() {
  const {
    speed,
    overGround,
    own,
    legSpeeds,
    launchDwellS,
    scheduledStartMs,
    scheduledRun,
    scheduledPolar,
    suggestedMode
  } = S.route;
  return {
    speed,
    overGround,
    own,
    legSpeeds,
    launchDwellS,
    scheduledStartMs,
    scheduledRun,
    scheduledPolar,
    suggestedMode
  };
}
function push(step: RouteStep): void {
  if (S.message?.undo === UNDO) update(S, { message: null });
  update(S.route, { history: [...S.route.history, step].slice(-MAX_UNDO) });
}
export function rememberLine(change: 'line' | 'plan' | 'task'): void {
  push({
    kind: 'line',
    line: lineNow(),
    ...(change !== 'line' && { timing: timingNow() }),
    ...(change === 'task' && { t: S.t })
  });
}
export function rememberTiming(): void {
  push({ kind: 'timing', timing: timingNow() });
}
export function removeSaved(id: string): boolean {
  const index = S.routes.findIndex(one => one.id === id);
  if (index === -1) return false;
  push({ kind: 'removal', removed: S.routes[index]!, index });
  update(S, { routes: S.routes.toSpliced(index, 1) });
  return true;
}
/** Only a line edit can require the camera to move. */
export function restore(): RouteStep['kind'] | undefined {
  const { history, beforeDrag } = S.route;
  const step = history.at(-1);
  if (!step || beforeDrag) return;
  if (S.message?.undo === UNDO) update(S, { message: null });
  update(S.route, { history: history.slice(0, -1) });
  if (step.kind === 'removal') {
    const { removed, index } = step;
    const exists = S.routes.some(
      r => r.id === removed.id || (r.controlled === removed.controlled && isSameLine(r.points, removed.points))
    );
    if (!exists) update(S, { routes: S.routes.toSpliced(index, 0, removed) });
  } else {
    if (step.timing) update(S.route, step.timing);
    if (step.kind === 'line') {
      update(S.route, { ...step.line, selected: null });
      if (step.t !== undefined) update(S, { t: step.t });
    }
  }
  return step.kind;
}
