/** The route pane: its picture and tools, and the pages for legs, mountain wave, export and saved routes. */
import type { ComponentType } from 'preact';
import { valueOf } from '@av/feed';
import { lengthOf, type Flight } from '@av/pilot';
import { faiOverlay } from '@av/pilot/fai';
import {
  CLEARANCE,
  format,
  isOnline,
  isWide,
  keptRoute,
  ROUTE_PAGES,
  S,
  stableOrigin,
  type RoutePage
} from '@av/state/view';
import { Fab, IconButton, Sign, Svg } from '@av/ui';
import { nameAround, nameOfTurn } from '../map/near.ts';
import { Head, judged, RoughTime } from '../parts/Head.tsx';
import { usePart } from '../parts/lazy.ts';
import { useBeat } from '../parts/hooks.ts';
import { NoPicture } from '../parts/Nothing.tsx';
import { xcFinder } from './finder.ts';
import type { PaneView } from '../parts/panes.ts';
import { Tabs } from '../parts/Tabs.tsx';
import { GOAL_HINT, TapHint } from '../parts/TapHint.tsx';
import { deselect } from './commands.ts';
import { inViewRoute, xcSpot } from './selection.ts';
import { awaited, landsAt, metresNow, roughText, reliefOf, routeNow, verdictAlong, zonesOf } from './flight.ts';
import { Legs } from './Legs.tsx';
import './onmap.ts';
import { routeProfile } from './profile.ts';
import { Saved } from './Saved.tsx';
import { Send } from './Send.tsx';
import { Tools } from './Tools.tsx';
import { WavePage } from './wave/WavePage.tsx';
import { RouteValues } from './Values.tsx';
import { asWing } from './wing.ts';
import { XcWait } from './XcWait.tsx';
import { paneIcons } from '@av/tokens/pane-icons';

interface PageProps {
  /** Null while the ground or the forecast is loading. */
  readonly flown: Flight | null;
  readonly w: number;
}
const XcPage = () => {
  const Comp = usePart(xcFinder, isOnline());
  return Comp ? <Comp /> : <XcWait />;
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
  ...props
}: PageProps & {
  readonly of: readonly { readonly id: RoutePage; readonly name: string; readonly label?: string }[];
  readonly open: RoutePage | '';
}) {
  const Body = open && PAGES[open].Body;
  return (
    <>
      <Tabs of={of} open={open} act={id => `route-page:${id}`} />
      {Body && (
        <section key={open} class="over">
          <Body {...props} />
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
  const { art, hits, wing } = routeProfile(flown, land, w, isWide() || S.page ? HIGH : undefined);
  return (
    <>
      <RouteValues flown={flown} />
      <div data-slide={`route:${w}`} class="route-side">
        <Svg of={art} hits={hits} surface={asWing(flown)} />
        <Svg of={wing(metresNow())} />
      </div>
    </>
  );
}
/** Before there is a route: find an XC task, draw one, or open a saved one. */
function NoLine({ w }: Pick<PageProps, 'w'>) {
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
            <Sign icon={paneIcons.edit} name="Draw the line on the map" />
          ) : (
            <TapHint
              {...(inView && (open !== 'xc' || S.route.given)
                ? GOAL_HINT
                : { icon: 'glide', name: 'Tap the map: start' })}
            />
          )
        }
      >
        <IconButton act="route-draw" icon={paneIcons.edit} label="Freehand" pressed={drawing} />
        {history.length > 0 && <IconButton act="route-undo" icon="undo" label="Undo" />}
      </Head>
      <Section of={NO_LINE_TABS} open={open} w={w} flown={null} />
    </>
  );
}
const faiScore = ([pts, badge, scoredM]: ReturnType<typeof faiOverlay>, rawM: number, dist: (m: number) => string) =>
  badge && `${badge}${Math.abs(scoredM - rawM) >= 100 ? ` ${dist(scoredM)} ·` : ''} ${Math.round(pts)} pt`;
const hasLine = (): boolean => S.route.points.length > 1;
/** From now to the landing, drawn and in words: the title button hides the line under the title. */
function timesOf(flown: Flight) {
  const { clock } = format();
  const end = landsAt(flown);
  const at = end === null ? '' : clock(end);
  const rough = flown.rough.at(-1)!;
  const from = `${clock(S.t)}–`;
  return [
    <>
      {from}
      {at && <RoughTime text={at} rough={rough} />}
    </>,
    from + (at && roughText(at, rough, true))
  ] as const;
}
function RouteHead({ flown, isOpen }: { readonly flown: Flight | null; readonly isOpen: boolean }) {
  const { distance } = format();
  const { points } = S.route;
  const kept = keptRoute(points);
  const rawM = flown?.metres ?? lengthOf(points);
  const length = distance(rawM);
  const warning = S.route.controlled && CLEARANCE;
  const [span, times] = flown ? timesOf(flown) : [];
  const fai = flown && faiScore(faiOverlay(points), rawM, distance);
  const from = !kept && nameOfTurn(stableOrigin(points)!);
  const parts = [kept && length, span, fai, from].filter(Boolean);
  const details = parts.flatMap((part, i) => (i ? [', ', part] : [part]));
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
      name={[headTitle, 'Route', warning].filter(Boolean).join(', ')}
      more={[kept && length, times, fai, from].filter(Boolean).join(', ')}
    >
      <IconButton
        act={kept ? `route-forget:${kept.id}` : 'route-keep'}
        icon="star"
        label={kept ? 'Saved' : 'Save'}
        filled={!!kept}
      />
      <IconButton act="show:share" icon={paneIcons.share} label="Share" />
      {!isWide() && (
        <IconButton
          act={more}
          icon={isOpen ? paneIcons.down : paneIcons.chart}
          label={isOpen ? 'Collapse' : 'Legs'}
          bold={isOpen}
        />
      )}
    </Head>
  );
}
function Route({ w }: { readonly w: number }) {
  if (!hasLine()) return <NoLine w={w} />;
  const flown = routeNow();
  const wide = isWide();
  /* the wide layout has room for a page and the tools */
  const open = ROUTE_PAGES.find(id => id === (S.page ?? (wide ? 'legs' : null)));
  return (
    <>
      <RouteHead flown={flown} isOpen={open !== undefined} />
      <Picture flown={flown} w={w} />
      {(!open || wide) && <Tools flown={flown} />}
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
  deselect
};
