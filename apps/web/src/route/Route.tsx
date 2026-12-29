/** The route pane: its picture and tools, and the pages for legs, mountain wave, export and saved routes. */
import type { ComponentType } from 'preact';
import { valueOf } from '@av/feed';
import { lengthOf, type Flight } from '@av/pilot';
import { faiOverlay } from '@av/pilot/fai';
import { Blank, Fab, IconButton, Loading, Sign, Svg } from '@av/ui';
import { feed } from '../core/feed.ts';
import { format } from '../core/format.ts';
import { lazyUntilLoaded, loaded } from '../core/lazy.ts';
import { CLEARANCE, keptRoute, selectTurn } from '../core/routes.ts';
import { isWide } from '../core/size.ts';
import { ROUTE_PAGES, S, type RoutePage } from '../core/state.ts';
import { Head, judged } from '../parts/Head.tsx';
import { useBeat } from '../parts/hooks.ts';
import { NoPicture } from '../parts/Nothing.tsx';
import type { PaneView } from '../parts/panes.ts';
import { Tabs } from '../parts/Tabs.tsx';
import { GOAL_HINT, TapHint } from '../parts/TapHint.tsx';
import { hasSelection } from './commands.ts';
import { awaited, landsAt, metresNow, reliefOf, routeNow, verdictAlong, zonesOf } from './flight.ts';
import { Legs } from './Legs.tsx';
import './onmap.ts';
import { routeProfile, routeWing } from './profile.ts';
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
const xcFinder = lazyUntilLoaded(() => import('./XcFinder.tsx').then(({ XcFinder }) => XcFinder));
const XcPage = () => {
  if (!xcFinder.value && !feed().online) {
    return (
      <div class="wave-blank">
        <Blank size="tile" icon="nosignal" label="No signal" retry="retry" />
      </div>
    );
  }
  const Comp = loaded(xcFinder);
  return Comp ? (
    <Comp />
  ) : (
    <div class="picture-wait">
      <Loading label="Finding XC routes" />
    </div>
  );
};
const LegsPage = ({ flown }: PageProps) => flown && <Legs flown={flown} />;
const PAGES: Readonly<Record<RoutePage, { readonly name: string; readonly Body: ComponentType<PageProps> }>> = {
  legs: { name: 'Legs', Body: LegsPage },
  xc: { name: 'XC', Body: XcPage },
  wave: { name: 'Wave', Body: WavePage },
  send: { name: 'Export', Body: Send },
  saved: { name: 'Saved', Body: Saved }
};
const TABS = ROUTE_PAGES.map(id => ({ id, name: PAGES[id].name }));
const NO_LINE_TABS = [
  { id: 'xc', name: 'XC', label: 'XC tasks' },
  { id: 'saved', name: 'Saved', label: 'Saved routes' }
] as const;
/** Height of the picture where it has room: beside the map, and above a page, px. */
const HIGH = 220;

function Hint() {
  const { drawing, points } = S.route;
  if (drawing) return <Sign icon="edit" name="Draw the line on the map" />;
  return (
    <TapHint {...(points.length && S.page !== 'xc' ? GOAL_HINT : { icon: 'glide', name: 'Tap the map: start' })} />
  );
}
/** Before there is a route: find an XC task, draw one, or open a saved one. */
function NoLine() {
  const open = S.page === 'xc' || S.page === 'saved' ? S.page : '';
  const Body = open ? PAGES[open].Body : null;
  return (
    <>
      <Head title="Route" sub={<Hint />}>
        <IconButton act="route-draw" icon="edit" label="Freehand" pressed={S.route.drawing} />
        {S.route.history.length > 0 && <IconButton act="route-undo" icon="undo" label="Undo" />}
      </Head>
      <Tabs of={NO_LINE_TABS} open={open} act="route-page" />
      {Body && (
        <section key={open} class="over">
          <Body flown={null} w={0} />
        </section>
      )}
    </>
  );
}
function RouteHead({ flown, isOpen }: { readonly flown: Flight | null; readonly isOpen: boolean }) {
  const { distance, clock } = format();
  const { points } = S.route;
  const { id, name } = keptRoute(points) ?? {};
  const warning = S.route.controlled && CLEARANCE;
  const isSaved = id !== undefined;
  const rawM = flown?.metres ?? lengthOf(points);
  const length = distance(rawM);
  const times = flown && `${clock(S.t)}–${clock(landsAt(flown))}`;
  const [pts, badge, scoredM] = faiOverlay(points);
  const xc =
    flown &&
    badge &&
    `${badge}${Math.abs(scoredM - rawM) >= 100 ? ` ${distance(scoredM)} ·` : ''} ${Math.round(pts)} pt`;
  const details = [name && length, times, xc].filter(Boolean).join(', ');
  const more = isOpen ? 'route-page:' : 'route-page:legs';
  return (
    <Head
      {...judged(verdictAlong(points))}
      why={null}
      title={name || length}
      sub={
        warning ? (
          <>
            <b>{warning}</b>
            <br />
            {details}
          </>
        ) : (
          details
        )
      }
      act={isWide() ? undefined : more}
      name={['Route', name || length, warning].filter(Boolean).join(', ')}
    >
      <IconButton
        act={isSaved ? `route-forget:${id}` : 'route-keep'}
        icon="star"
        label={isSaved ? 'Saved' : 'Save'}
        pressed={isSaved}
        filled={isSaved}
      />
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
  const relief = valueOf(reliefOf(points));
  if (!flown || !relief) return <NoPicture of={awaited(points)} />;
  const land = { points, relief, zones: zonesOf(points).zones };
  const h = isWide() || S.page ? HIGH : undefined;
  return (
    <>
      <RouteValues flown={flown} />
      <div data-slide={`route:${w}`} class="route-side" {...asWing(flown)}>
        <Svg of={routeProfile(flown, land, w, h)} />
        <Svg of={routeWing(flown, land, metresNow(), w, h)} />
      </div>
    </>
  );
}
function Page(p: PageProps & { readonly id: RoutePage }) {
  const { Body } = PAGES[p.id];
  return (
    <>
      <Tabs of={TABS} open={p.id} act="route-page" />
      <section key={p.id} class="over">
        <Body flown={p.flown} w={p.w} />
      </section>
    </>
  );
}
const hasLine = (): boolean => S.route.points.length > 1;
function Route({ w }: { readonly w: number }) {
  if (!hasLine()) return <NoLine />;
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
  selectTurn(null);
  return true;
}
export const routePane: PaneView = {
  Body: Route,
  Corner,
  folds: true,
  firstPage: () => (hasLine() ? 'legs' : null),
  undo: 'route-undo',
  deselect
};
