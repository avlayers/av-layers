/** The one screen everything happens on: a map, a bar of time under it, one pane between them. Drawn again from the state after every change. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Fab, Icon, Loading, Toast } from '@av/ui';
import type { IconName } from '@av/tokens/icons';
import type { PilotId } from '@av/pilot';
import { Key } from '../layers/Key.tsx';
import { WindHeight } from '../layers/WindHeight.tsx';
import { MapView } from '../map/MapView.tsx';
import { photoCredits } from '../map/photo.ts';
import { isDarkMap } from '../map/scene.tsx';
import { forecastAt } from '../core/bars.ts';
import { feed, U, weekOf, runOn, clockNow } from '../core/world.ts';
import { bring, later } from '../core/later.ts';
import { render } from '../core/run.ts';
import { isDark, S, type FullPage } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { PageHead } from './Head.tsx';
import { attachPane, isTight } from './pane.ts';
import { isLow, isWide, paneWidth } from './size.ts';
import { pageView, paneView } from './panes.ts';
import { TimeBar } from './timebar.tsx';
import { WeekRows } from './WeekRows.tsx';

const PILOT: Readonly<Record<PilotId, IconName>> = { student: 'learn', tandem: 'tandem', local: 'you', xc: 'xc' };
export const pilotIcon = (): IconName => PILOT[S.pilot];

/** No signal, a late forecast, still loading, or no forecast at all for this place. */
function Signal() {
  const at = forecastAt();
  const state = at ? weekOf(at).state : 'loading';
  const run = at && runOn(dayOf(S.t), at);
  const hour = () => (run ? U().clock(clockNow().t(run.cycle)) : '');
  if (state === 'loading') return <Loading label="Loading the forecast" />;
  if (!feed().online)
    return (
      <div class="signal" role="status" aria-label="No signal. This is the forecast on your phone">
        <Icon id="off" size={18} weight={2.4} />
        {hour()}
      </div>
    );
  return run?.late ? (
    <div class="signal" role="status" data-late aria-label="The newer forecast is late. This is the one before">
      <Icon id="clock" size={18} weight={2.5} />
      {hour()}
    </div>
  ) : null;
}

function Corners() {
  return (
    <>
      <div class="corner" data-side="left">
        <Fab act="show:you" icon={pilotIcon()} label="You: limits and settings" word="You" />
      </div>
      {!isTight() && (
        <div class="corner" data-side="right">
          <Fab act="show:find" icon="search" label="Find" word="Find" />
        </div>
      )}
    </>
  );
}
const busy = (): boolean => {
  const { map } = S;
  return map.layer !== 'call' || map.wind || map.airspace || map.cloud || map.pressure || map.meeting || map.live;
};
export const LayersButton = () => (
  <Fab act="layers" icon="layers" label="Layers" on={S.pane === 'layers' || busy()} word="Layers" />
);
export const ReliefButton = () => <Fab act="relief" icon="cube" label="The mountains in 3D" on={S.relief} word="3D" />;
function Tools() {
  return (
    <>
      <div data-side="left">
        <Fab act="board" icon="star" label="My launches" word="Mine" />
      </div>
      <div>
        <Fab act="near" icon="near" label="Where I am" on={!!S.me} word="Me" />
        <Fab act="glide" icon="slope" label="Glide: how far from here" word="Glide" />
        <Fab act="route" icon="route" label="Draw a route" word="Route" />
        <ReliefTools />
        <ReliefButton />
        <LayersButton />
      </div>
    </>
  );
}

function Panel() {
  const { pane } = S;
  const view = paneView(pane);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    attachPane(body.current);
    return () => attachPane(null);
  }, []);
  return (
    <div class="panel">
      {pane && !view?.fixed && (
        <button class="grab" data-pane data-act="lower" aria-label={pane === 'launch' && S.page ? 'Lower' : 'Close'}>
          <i />
        </button>
      )}
      <div class="pane-body" data-pane ref={body}>
        <div class="pane-page" key={pane ?? 'none'} data-pane-page={pane ?? 'none'}>
          {view && <view.Body w={paneWidth()} />}
          {S.week && (pane === 'route' || pane === 'glide' || pane === 'zone') && <WeekRows />}
        </div>
      </div>
      {!view?.timeless && <TimeBar />}
    </div>
  );
}

function Phone() {
  const view = paneView(S.pane);
  const Low = view?.Low;
  const Top = view?.Top;
  return (
    <>
      <Signal />
      {Top ? <Top /> : <Corners />}
      <WindHeight />
      <div class="low">
        <div class="floats">
          {Low ? <Low /> : S.pane ? null : <Tools />}
          {!view?.tool && S.pane !== 'layers' && S.pane !== 'board' && !S.page && <Key />}
          {(!S.pane || feed().invented) && <Credit />}
        </div>
        <Panel />
      </div>
    </>
  );
}
/** Whose land and data this is. */
export const Credit = () => (
  <button class="credit" data-look={isDarkMap() ? 'dark' : 'light'} data-act="show:sources" aria-label="Sources">
    © OSM
    {photoCredits().map(name => (
      <span key={name}>{name}</span>
    ))}
    {feed().invented && <b>Sample</b>}
  </button>
);

/** The 3D view comes with its first use. */
const relief = later(async () => {
  const { Relief, Compass } = await import('../relief/Relief.tsx');
  return { Relief, Compass };
});
function Side() {
  const part = S.relief
    ? bring(relief, () => {
        S.relief = S.stand = false;
      })
    : null;
  return part && <part.Relief />;
}
/** What only the 3D view has: the compass, and on a launch the eye that stands there. */
export const ReliefTools = () =>
  S.relief ? (
    <>
      {relief.value && <relief.value.Compass />}
      {S.pane === 'launch' && <Fab act="stand" icon="eye" label="Stand on launch and look around" on={S.stand} />}
    </>
  ) : null;

/** A big screen has a page of its own; phones never load it. */
const wide = later(async () => (await import('./Wide.tsx')).Wide);
const AGAIN_MS = 3000;
function Big() {
  const Wide = bring(wide, () => {
    setTimeout(render, AGAIN_MS);
  });
  return Wide && <Wide />;
}

/** A page over everything. While it is open keys and screen readers stay in it; then the focus goes back to where it came from. */
function Cover({ name }: { readonly name: FullPage }) {
  const own = useRef<HTMLDivElement>(null);
  const Page = pageView(name);
  useLayoutEffect(() => {
    const page = own.current!;
    const before = document.activeElement;
    const under = [...page.parentElement!.children].filter(
      (el): el is HTMLElement => el instanceof HTMLElement && el !== page && !el.matches('.page-veil')
    );
    for (const el of under) el.inert = true;
    page.focus({ preventScroll: true });
    return () => {
      for (const el of under) el.inert = false;
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div class="page" ref={own} data-page={name} role="dialog" aria-modal="true" tabIndex={-1}>
      {Page ? (
        <Page />
      ) : (
        <>
          <PageHead />
          <Loading label="Loading" />
        </>
      )}
    </div>
  );
}
export function App() {
  const big = isWide();
  return (
    <div
      class="app"
      data-look={isDark() ? 'dark' : 'light'}
      data-wide={big ? '' : undefined}
      data-low={isLow() ? '' : undefined}
      style={{ '--side': `${paneWidth()}px` }}
      data-words={S.words ? '' : undefined}
      data-hello={S.hello && !S.pane && !S.full ? '' : undefined}
      data-still={S.still ? '' : undefined}
    >
      <MapView />
      <Side />
      {big ? <Big /> : <Phone />}
      {S.full && big && <i class="page-veil" data-act="shut:all" />}
      {S.full && <Cover key={S.full} name={S.full} />}
      {S.toast && (
        <Toast>
          <Icon id={S.toast.icon} size={20} weight={2.2} />
          {S.toast.text ?? <Icon id={S.toast.done ? 'check' : 'close'} size={20} weight={3} />}
        </Toast>
      )}
    </div>
  );
}
