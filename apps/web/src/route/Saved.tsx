/** Routes the pilot kept, and the one on the map while it is new. */
import { boxOf, lengthOf, type Flight, type Pos } from '@av/pilot';
import { f } from '@av/sky/math';
import { light } from '@av/tokens';
import { Icon, IconButton, Mark, Svg } from '@av/ui';
import { isWide } from '../core/size.ts';
import { S, type SavedRoute } from '../core/state.ts';
import { U } from '../core/world.ts';
import { flight, lineKey } from './flight.ts';

const SIZE = 44;
const RIM = 5;
/** A line as a small picture. */
function thumb(points: readonly Pos[]): string {
  const [left, top, right, bottom] = boxOf(points);
  const scale = (SIZE - 2 * RIM) / Math.max(right - left, bottom - top, 1);
  const line = points.map(([x, y]) => `${f(RIM + (x - left) * scale)} ${f(RIM + (y - top) * scale)}`).join('L');
  return `<svg width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}" aria-hidden="true"><path d="M${line}" fill="none" stroke="${light.plan}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}
const NewRoute = ({ metres }: Flight) => (
  <div class="route-row" data-here>
    <Svg of={thumb(S.route.points)} />
    <b>{S.route.name || U().distance(metres)}</b>
    <button class="button" data-tone="plan" data-act="route-keep" aria-label="Keep this route">
      <Icon id="save" size={22} weight={2.3} />
    </button>
  </div>
);
function KeptRoute({ route: { id, name, points } }: { readonly route: SavedRoute }) {
  const length = U().distance(lengthOf(points));
  const isHere = lineKey(points) === lineKey(S.route.points);
  const { verdict = 'unknown', soft = false } = flight(points, S.t) ?? {};
  return (
    <div class="route-row" data-here={isHere ? '' : undefined}>
      <button data-act={`route-load:${id}`} aria-label={`${name}, ${length}`}>
        <Svg of={thumb(points)} />
        <b>{name}</b>
        <span>
          {length}
          <Mark kind={verdict} size={24} soft={soft} />
        </span>
      </button>
      <IconButton act={`route-forget:${id}`} icon="trash" label={`Remove ${name}`} size={19} />
    </div>
  );
}
const Empty = () => (
  <div class="wave-blank">
    <Icon id="route" size={34} />
  </div>
);
/** `flown` is the route on the map, null while there is none. */
export function Saved({ flown }: { readonly flown: Flight | null }) {
  const { route, routes } = S;
  const isKept = routes.some(({ points }) => lineKey(points) === lineKey(route.points));
  return (
    <div class="rows" data-scroll style={{ '--most': isWide() ? 'none' : '236px' }}>
      {flown && !isKept && <NewRoute {...flown} />}
      {routes.map(one => (
        <KeptRoute key={one.id} route={one} />
      ))}
      {!routes.length && !flown && <Empty />}
    </div>
  );
}
