/** The saved routes, and the open one while it is not saved. */
import { boxOf, lengthOf, WAITING, type Pos, type Settled } from '@av/pilot';
import { shapes } from '@av/sky';
import { circle, drawing, path } from '@av/sky/svg';
import { Icon, IconButton, Mark, Svg } from '@av/ui';
import { markOf } from '../core/assessment.ts';
import { format } from '../core/format.ts';
import { CLEARANCE, isSameLine, keptRoute } from '../core/routes.ts';
import { S, type SavedRoute } from '../core/state.ts';
import { useLoadedRows } from '../parts/loadedRows.ts';
import { briefCall } from './brief.ts';
import { verdictAlong } from './flight.ts';

const SIZE = 44;
const RIM = 5;
/** The line as a small picture, with a dot at the start. */
export function thumb(points: readonly Pos[]): string {
  const [left, top, right, bottom] = boxOf(points);
  const scale = (SIZE - 2 * RIM) / Math.max(right - left, bottom - top, 1);
  const line = points.map(([x, y]): shapes.Pt => [
    SIZE / 2 + (x - (left + right) / 2) * scale,
    SIZE / 2 + (y - (top + bottom) / 2) * scale
  ]);
  return drawing(
    '',
    { width: SIZE, height: SIZE },
    path('route-thumb', shapes.polyline(line)) + circle('route-thumb-start', ...line[0]!, 4)
  );
}
const NewRoute = ({ points }: Pick<SavedRoute, 'points'>) => (
  <div class="route-row" data-here>
    <Svg of={thumb(points)} />
    <b>{format().distance(lengthOf(points))}</b>
    <IconButton act="route-keep" icon="star" label="Save" size="sm" pressed={false} />
  </div>
);
const callOf = (points: readonly Pos[], isOpen: boolean): Settled =>
  isOpen ? verdictAlong(points) : briefCall(points);
interface SavedRowProps {
  readonly route: SavedRoute;
  readonly isLoaded: boolean;
}
function SavedRow({ route: { id, name, points, controlled }, isLoaded }: SavedRowProps) {
  const length = format().distance(lengthOf(points));
  const isHere = controlled === S.route.controlled && isSameLine(points, S.route.points);
  const title = controlled ? `${CLEARANCE} · ${name}` : name;
  const call = isLoaded ? callOf(points, isHere) : WAITING;
  return (
    <div class="route-row" data-here={isHere ? '' : undefined}>
      <button data-act={`route-load:${id}`} aria-label={`${title}, ${length}`}>
        <Svg of={thumb(points)} />
        <b>{title}</b>
        <span>
          {length}
          <Mark kind={markOf(call)} soft={call.soft} />
        </span>
      </button>
      <IconButton act={`route-forget:${id}`} icon="star" label={`Saved: ${name}`} word="" size="sm" pressed filled />
    </div>
  );
}
const Empty = () => (
  <div class="wave-blank">
    <Icon id="route" size="xl" />
  </div>
);
/** Least height of a row, px. */
const ROW_H = 54;
export function Saved() {
  const { routes } = S;
  const { points } = S.route;
  const isNew = points.length > 1 && !keptRoute(points);
  const { list, isLoaded } = useLoadedRows(ROW_H);
  return (
    <div class="rows" data-scroll ref={list} style={{ '--row': `${ROW_H}px` }}>
      {isNew && <NewRoute points={points} />}
      {routes.map((one, i) => (
        <SavedRow key={one.id} route={one} isLoaded={isLoaded(i)} />
      ))}
      {!routes.length && !isNew && <Empty />}
    </div>
  );
}
