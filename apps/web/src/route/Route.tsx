/** The route pane: its picture and tools, and the pages for legs, mountain wave, export and saved routes. */
import type { ComponentType } from 'preact';
import { valueOf } from '@av/feed';
import { lengthOf, type Flight } from '@av/pilot';
import { faiOverlay } from '@av/pilot/fai';
import { Blank, Fab, IconButton, Loading, Sign, Svg } from '@av/ui';
import { feed } from '../core/feed.ts';
import { stableOrigin } from '../core/forecast.ts';
import { format } from '../core/format.ts';
import { lazyUntilLoaded, loaded } from '../core/lazy.ts';
import { CLEARANCE, keptRoute, selectTurn } from '../core/routes.ts';
import { isWide } from '../core/size.ts';
import { ROUTE_PAGES, S, type RoutePage } from '../core/state.ts';
import { nameAround, nameOfTurn } from '../map/near.ts';
import { Head, judged } from '../parts/Head.tsx';
import { useBeat } from '../parts/hooks.ts';
import { NoPicture } from '../parts/Nothing.tsx';
import type { PaneView } from '../parts/panes.ts';
import { Tabs } from '../parts/Tabs.tsx';
import { GOAL_HINT, TapHint } from '../parts/TapHint.tsx';
import { hasSelection, inViewRoute, isStartGiven, xcSpot } from './commands.ts';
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
const xcFinder = lazyUntilLoaded(() => import('./XcFinder.tsx').then(m => m.XcFinder));
const XcPage = () => {
  const online = feed().online;
  const Comp = (xcFinder.value || online) && loaded(xcFinder);
  return Comp ? (
    <Comp />
  ) : (
    <div class={online ? 'picture-wait' : 'wave-blank'}>
      {online ? (
        <Loading label="Finding XC routes" />
      ) : (
        <Blank size="tile" icon="nosignal" label="No signal" retry="retry" />
      )}
    </div>
  );
};
const PAGES: Readonly<Record<RoutePage, { readonly name: string; readonly Body: ComponentType<PageProps> }>> = {
  legs: { name: 'Legs', Body: ({ flown }) => flown && <Legs flown={flown} /> },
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

function Section({
  of,
  open,
  flown,
  w
}: {
  readonly of: Parameters<typeof Tabs>[0]['of'];
  readonly open: RoutePage | '';
  readonly flown?: Flight | null;
  readonly w?: number;
}) {
  const Body = open && PAGES[open].Body;
  return (
    <>
      <Tabs of={of} open={open} act="route-page" />
      {Body && (
        <section key={open} class="over">
          <Body flown={flown!} w={w!} />
        </section>
      )}
    </>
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
/** Before there is a route: find an XC task, draw one, or open a saved one. */
function NoLine() {
  const { points, drawing, history } = S.route;
  const open = S.page === 'xc' || S.page === 'saved' ? S.page : '';
  const inView = inViewRoute();
  const orig = inView && (open === 'xc' ? stableOrigin(points) : points[0]);
  const title =
    (orig && nameOfTurn(orig)) ||
    (open === 'xc' && (valueOf(xcSpot())?.name || nameAround([S.map.x, S.map.y]))) ||
    'Route';
  return (
    <>
      <Head
        title={title}
        sub={
          drawing ? (
            <Sign icon="edit" name="Draw the line on the map" />
          ) : (
            <TapHint
              {...(inView && (open !== 'xc' || isStartGiven())
                ? GOAL_HINT
                : { icon: 'glide', name: 'Tap the map: start' })}
            />
          )
        }
      >
        <IconButton act="route-draw" icon="edit" label="Freehand" pressed={drawing} />
        {history.length > 0 && <IconButton act="route-undo" icon="undo" label="Undo" />}
      </Head>
      <Section of={NO_LINE_TABS} open={open} />
    </>
  );
}
const faiScore = ([pts, badge, scoredM]: ReturnType<typeof faiOverlay>, rawM: number, dist: (m: number) => string) =>
  badge && `${badge}${Math.abs(scoredM - rawM) >= 100 ? ` ${dist(scoredM)} ·` : ''} ${Math.round(pts)} pt`;
const hasLine = (): boolean => S.route.points.length > 1;
function RouteHead({ flown, isOpen }: { readonly flown: Flight | null; readonly isOpen: boolean }) {
  const { distance, clock } = format();
  const { points } = S.route;
  const kept = keptRoute(points);
  const rawM = flown?.metres ?? lengthOf(points);
  const length = distance(rawM);
  const warning = S.route.controlled && CLEARANCE;
  const details = [
    kept && length,
    ...(flown ? [`${clock(S.t)}–${clock(landsAt(flown))}`, faiScore(faiOverlay(points), rawM, distance)] : []),
    !kept && nameOfTurn(stableOrigin(points)!)
  ]
    .filter(Boolean)
    .join(', ');
  const more = isOpen ? 'route-page:' : 'route-page:legs';
  const headTitle = kept?.name || length;
  return (
    <Head
      {...judged(verdictAlong(points))}
      why={null}
      title={headTitle}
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
      name={['Route', headTitle, warning].filter(Boolean).join(', ')}
    >
      <IconButton
        act={kept ? `route-forget:${kept.id}` : 'route-keep'}
        icon="star"
        label={kept ? 'Saved' : 'Save'}
        pressed={!!kept}
        filled={!!kept}
      />
      <IconButton act="show:share" icon="share" label="Share" />
      {!isWide() && (
        <IconButton act={more} icon={isOpen ? 'down' : 'chart'} label={isOpen ? 'Collapse' : 'Legs'} bold={isOpen} />
      )}
    </Head>
  );
}
function Route({ w }: { readonly w: number }) {
  if (!hasLine()) return <NoLine />;
  const flown = routeNow();
  const wide = isWide();
  /* the wide layout has room for a page and the tools */
  const open = ROUTE_PAGES.find(id => id === (S.page ?? (wide ? 'legs' : null)));
  return (
    <>
      <RouteHead flown={flown} isOpen={open !== undefined} />
      <Picture flown={flown} w={w} />
      {(!open || wide) && <Tools />}
      {open && <Section of={TABS} open={open} flown={flown} w={w} />}
    </>
  );
}
export const routePane: PaneView = {
  Body: Route,
  Corner: () => <Fab act="over:airspace" icon="air" label="Airspace" word="Airspace" on={S.map.airspace} />,
  folds: true,
  firstPage: () => (hasLine() ? 'legs' : null),
  undo: 'route-undo',
  deselect() {
    if (!hasSelection()) return false;
    selectTurn(null);
    return true;
  }
};
