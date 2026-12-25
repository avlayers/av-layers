/** The saved routes, and the open one while it is not saved. */
import { boxOf, lengthOf, type Flight, type Pos } from '@av/pilot';
import { shapes } from '@av/sky';
import { drawing, path } from '@av/sky/svg';
import { Icon, IconButton, Mark, Svg } from '@av/ui';
import { format } from '../core/format.ts';
import { S, type SavedRoute } from '../core/state.ts';
import { flight, lineKey } from './flight.ts';

const SIZE = 44;
const RIM = 5;
/** The line as a small picture. */
function thumb(points: readonly Pos[]): string {
  const [left, top, right, bottom] = boxOf(points);
  const scale = (SIZE - 2 * RIM) / Math.max(right - left, bottom - top, 1);
  const line = points.map(([x, y]): shapes.Pt => [RIM + (x - left) * scale, RIM + (y - top) * scale]);
  return drawing('', { width: SIZE, height: SIZE }, path('route-thumb', shapes.polyline(line)));
}
const NewRoute = ({ metres }: Flight) => (
  <div class="route-row" data-here>
    <Svg of={thumb(S.route.points)} />
    <b>{S.route.name || format().distance(metres)}</b>
    <button class="button" data-tone="plan" data-act="route-keep" aria-label="Save this route">
      <Icon id="save" />
    </button>
  </div>
);
function SavedRow({ route: { id, name, points } }: { readonly route: SavedRoute }) {
  const length = format().distance(lengthOf(points));
  const isHere = lineKey(points) === lineKey(S.route.points);
  const { verdict = 'unknown', soft = false } = flight(points, S.t) ?? {};
  return (
    <div class="route-row" data-here={isHere ? '' : undefined}>
      <button data-act={`route-load:${id}`} aria-label={`${name}, ${length}`}>
        <Svg of={thumb(points)} />
        <b>{name}</b>
        <span>
          {length}
          <Mark kind={verdict} soft={soft} />
        </span>
      </button>
      <IconButton act={`route-forget:${id}`} icon="trash" label={`Remove ${name}`} size="sm" />
    </div>
  );
}
const Empty = () => (
  <div class="wave-blank">
    <Icon id="route" size="xl" />
  </div>
);
/** `flown` is the open route, null without one. */
export function Saved({ flown }: { readonly flown: Flight | null }) {
  const { route, routes } = S;
  const isSaved = routes.some(({ points }) => lineKey(points) === lineKey(route.points));
  return (
    <div class="rows" data-scroll>
      {flown && !isSaved && <NewRoute {...flown} />}
      {routes.map(one => (
        <SavedRow key={one.id} route={one} />
      ))}
      {!routes.length && !flown && <Empty />}
    </div>
  );
}
