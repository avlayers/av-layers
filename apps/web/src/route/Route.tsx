/** The route pane: its picture and tools, and the pages for legs, a group, mountain wave, export and saved routes. */
import type { ComponentType } from 'preact';
import { valueOf } from '@av/feed';
import { lengthOf, type Flight } from '@av/pilot';
import { Fab, IconButton, Svg } from '@av/ui';
import { format } from '../core/format.ts';
import { isWide } from '../core/size.ts';
import { ROUTE_PAGES, S, type RoutePage } from '../core/state.ts';
import { hourOf } from '../core/time.ts';
import { hourScale } from '../paint/chart.ts';
import { Head, judged } from '../parts/Head.tsx';
import { useBeat } from '../parts/hooks.ts';
import { Nothing } from '../parts/Nothing.tsx';
import type { PaneView } from '../parts/panes.ts';
import { Tabs } from '../parts/Tabs.tsx';
import { hasSelection, select } from './commands.ts';
import { awaited, landsAt, metresNow, reliefOf, routeNow, verdictAlong, zonesOf } from './flight.ts';
import { groupChart } from './group.ts';
import { Legs } from './Legs.tsx';
import './onmap.ts';
import { routeProfile } from './profile.ts';
import { Saved } from './Saved.tsx';
import { Send } from './Send.tsx';
import { Tools } from './Tools.tsx';
import { WavePage } from './wave/WavePage.tsx';
import { RouteValues } from './Values.tsx';
import { asWing } from './wing.ts';

interface PageProps {
  /** Null while the ground or the forecast is loading. */
  readonly flown: Flight | null;
  readonly w: number;
}
const LegsPage = ({ flown }: PageProps) => flown && <Legs flown={flown} />;
const GroupPage = ({ flown, w }: PageProps) =>
  flown && (
    <>
      <Svg of={groupChart(flown, w)} />
      {isWide() && <Svg of={hourScale(w)} />}
    </>
  );
const PAGES: Readonly<Record<RoutePage, { readonly name: string; readonly Body: ComponentType<PageProps> }>> = {
  legs: { name: 'Legs', Body: LegsPage },
  group: { name: 'Group ETA', Body: GroupPage },
  wave: { name: 'Wave', Body: WavePage },
  send: { name: 'Export', Body: Send },
  saved: { name: 'Saved', Body: Saved }
};
const TABS = ROUTE_PAGES.map(id => ({ id, name: PAGES[id].name }));
/** Height of the picture in the wide layout, px. */
const WIDE_H = 220;

function hintNow(): string {
  const { drawing, points } = S.route;
  if (drawing) return 'Draw the line on the map';
  return points.length ? 'Tap the map: goal' : 'Tap the map: start';
}
/** Before there is a route: draw one, or open a saved one. */
function NoLine() {
  const isOpen = S.page === 'saved';
  return (
    <>
      <Head title="Route" sub={hintNow()}>
        <IconButton act="route-page:saved" icon="star" label="Saved routes" word="Saved" pressed={isOpen} />
        <IconButton act="route-draw" icon="edit" label="Freehand" pressed={S.route.drawing} />
        {S.route.history.length > 0 && <IconButton act="route-undo" icon="undo" label="Undo" />}
      </Head>
      {isOpen && <Saved flown={null} />}
    </>
  );
}
function RouteHead({ flown, isOpen }: { readonly flown: Flight | null; readonly isOpen: boolean }) {
  const { distance, clock } = format();
  const length = distance(flown?.metres ?? lengthOf(S.route.points));
  const times = flown && `${clock(hourOf(S.t))}–${clock(hourOf(landsAt(flown)))}`;
  const more = isOpen ? 'route-page:' : 'route-page:legs';
  return (
    <Head
      {...judged(verdictAlong(S.route.points))}
      why={null}
      title={length}
      sub={times ?? undefined}
      act={isWide() ? undefined : more}
      name={`Route, ${length}`}
    >
      <IconButton act="route-page:send" icon="export" label="Export" />
      <IconButton act="show:share" icon="share" label="Share" />
      {!isWide() && (
        <IconButton act={more} icon={isOpen ? 'down' : 'chart'} label={isOpen ? 'Collapse' : 'Legs'} bold={isOpen} />
      )}
    </Head>
  );
}
function Picture({ flown, w }: PageProps) {
  useBeat();
  const { points } = S.route;
  const along = metresNow();
  const relief = valueOf(reliefOf(points));
  if (!flown || !relief) return <Nothing of={awaited(points)} />;
  const land = { points, relief, zones: zonesOf(points).zones };
  return (
    <>
      <RouteValues flown={flown} />
      <div data-slide={`route:${w}`} class="route-side" {...asWing(flown)}>
        <Svg of={routeProfile(flown, land, w, { h: isWide() ? WIDE_H : undefined, along })} />
      </div>
    </>
  );
}
function Page({ id, ...props }: PageProps & { readonly id: RoutePage }) {
  const { Body } = PAGES[id];
  return (
    <>
      <Tabs of={TABS} open={id} act="route-page" />
      <section key={id} class="over">
        <Body {...props} />
      </section>
    </>
  );
}
function Route({ w }: { readonly w: number }) {
  if (S.route.points.length < 2) return <NoLine />;
  const flown = routeNow();
  /* the wide layout has room for a page and the tools */
  const open = ROUTE_PAGES.find(id => id === (S.page ?? (isWide() ? 'legs' : null)));
  return (
    <>
      <RouteHead flown={flown} isOpen={open !== undefined} />
      <Picture flown={flown} w={w} />
      {(!open || isWide()) && <Tools />}
      {open && <Page id={open} flown={flown} w={w} />}
    </>
  );
}
const Corner = () => <Fab act="over:airspace" icon="air" label="Airspace" word="Airspace" on={S.map.airspace} />;
function deselect(): boolean {
  if (!hasSelection()) return false;
  select(null);
  return true;
}
export const routePane: PaneView = { Body: Route, Corner, weekRows: true, folds: true, undo: 'route-undo', deselect };
