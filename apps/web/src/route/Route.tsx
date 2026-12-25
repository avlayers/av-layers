/**
 * The pane of a route: draw with taps, drag to change. The bar of time becomes the start: slide it and the whole flight is checked again.
 * Behind the names: every leg, a group of three wings, the wave above the ridge, the way onto an instrument, and what was kept.
 */
import type { ComponentType } from 'preact';
import { valueOf } from '@av/feed';
import { inWords, lengthOf, ROUTE_REASONS, type Flight } from '@av/pilot';
import { Fab, Icon, IconButton, Svg } from '@av/ui';
import { isWide } from '../core/size.ts';
import { S, type RoutePage } from '../core/state.ts';
import { hourOf } from '../core/time.ts';
import { U } from '../core/world.ts';
import { axis } from '../paint/chart.ts';
import { GUTTER } from '../paint/text.ts';
import { ReliefButton, ReliefTools } from '../parts/doors.tsx';
import { Head } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import type { PaneView } from '../parts/panes.ts';
import './commands.ts';
import { awaited, landsAt, reliefOf, routeNow, zonesOf } from './flight.ts';
import { groupChart } from './group.ts';
import { Legs } from './Legs.tsx';
import './onmap.ts';
import { routeProfile } from './profile.ts';
import { Saved } from './Saved.tsx';
import { Send } from './Send.tsx';
import { Tools } from './Tools.tsx';
import { WavePage } from './wave/WavePage.tsx';

interface PageProps {
  /** null while the ground or the forecast loads. */
  readonly flown: Flight | null;
  readonly w: number;
}
const LegsPage = ({ flown }: PageProps) => flown && <Legs flown={flown} />;
const GroupPage = ({ flown, w }: PageProps) =>
  flown && (
    <>
      <Svg of={groupChart(flown, w)} />
      {isWide() && <Svg of={axis(w)} />}
    </>
  );
const PAGES: readonly { readonly id: RoutePage; readonly name: string; readonly Body: ComponentType<PageProps> }[] = [
  { id: 'legs', name: 'Legs', Body: LegsPage },
  { id: 'group', name: 'Group', Body: GroupPage },
  { id: 'wave', name: 'Wave', Body: WavePage },
  { id: 'send', name: 'Send', Body: Send },
  { id: 'saved', name: 'Saved', Body: Saved }
];
/** Height of the picture on a big screen, px. */
const WIDE_H = 220;

/** Nothing to fly yet: a line to draw, or one of those that were kept. */
function NoLine() {
  const isOpen = S.page === 'saved';
  return (
    <>
      <Head tone="plan" title={<Icon id="route" size={26} weight={2.2} />}>
        <IconButton act="route-page:saved" icon="save" label="Saved routes" pressed={isOpen} />
        <IconButton act="route-draw" icon="edit" label="Draw with a finger" pressed={S.route.drawing} />
        {S.route.past.length > 0 && <IconButton act="route-undo" icon="undo" label="Undo" />}
      </Head>
      {isOpen && <Saved flown={null} />}
    </>
  );
}
function RouteHead({ flown, isOpen }: { readonly flown: Flight | null; readonly isOpen: boolean }) {
  const { distance, clock } = U();
  const length = distance(flown?.metres ?? lengthOf(S.route.points));
  const reason = flown?.reason ? ROUTE_REASONS[flown.reason] : null;
  const verdict = flown?.verdict ?? 'unknown';
  const times = flown && `${clock(hourOf(S.t))}–${clock(hourOf(landsAt(flown)))}`;
  const more = isOpen ? 'route-page:' : 'route-page:legs';
  return (
    <Head
      tone={verdict}
      soft={flown?.soft ?? false}
      title={length}
      sub={times ?? undefined}
      sign={reason && reason.icon}
      act={isWide() ? undefined : more}
      name={`Route, ${length}`}
      say={inWords(verdict, reason?.name)}
    >
      <IconButton act="route-page:send" icon="send" label="Send to an instrument" />
      {!isWide() && (
        <IconButton
          act={more}
          icon={isOpen ? 'down' : 'chart'}
          label={isOpen ? 'Less' : 'Leg by leg'}
          weight={isOpen ? 2.6 : 2.2}
        />
      )}
    </Head>
  );
}
function Picture({ flown, w }: PageProps) {
  const { points } = S.route;
  const relief = valueOf(reliefOf(points));
  if (!flown || !relief) return <Nothing of={awaited(points)} />;
  const land = { points, relief, zones: zonesOf(points).zones };
  return (
    <div data-slide={`chart:${w}`} data-gutter={GUTTER} class="route-side">
      <Svg of={routeProfile(flown, land, w, isWide() ? WIDE_H : undefined)} />
    </div>
  );
}
function Route({ w }: { readonly w: number }) {
  if (S.route.points.length < 2) return <NoLine />;
  const flown = routeNow();
  /* a big screen has room for a page and the tools at once */
  const open = PAGES.find(({ id }) => id === (S.page ?? (isWide() ? 'legs' : null)));
  return (
    <>
      <RouteHead flown={flown} isOpen={open !== undefined} />
      <Picture flown={flown} w={w} />
      {(!open || isWide()) && <Tools />}
      {open && (
        <>
          <div class="page-names" role="tablist">
            {PAGES.map(({ id, name }) => (
              <button key={id} role="tab" aria-selected={open.id === id} data-act={`route-page:${id}`}>
                {name}
              </button>
            ))}
          </div>
          <section key={open.id} class="over">
            <open.Body flown={flown} w={w} />
          </section>
        </>
      )}
    </>
  );
}
const Top = () => (
  <>
    <div class="corner" data-side="left">
      <Fab act="close" icon="close" label="Close the route" />
    </div>
    <div class="corner" data-side="right">
      <ReliefButton />
      <ReliefTools />
      {S.relief && <Fab act="ride" icon="play" label="Fly along" />}
      <Fab act="over:airspace" icon="air" label="Airspace" on={S.map.airspace} />
    </div>
  </>
);
export const routePane: PaneView = { Body: Route, Top, Low: () => null, tool: true };
