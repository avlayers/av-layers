/**
 * One place, told in three depths. Low: this hour as a picture. Middle: one page of the day. Full screen: every page in one long scroll, with
 * the page names as places to jump to. The pane decides how deep (shell/pane.ts), this file says what is on it.
 */
import { edges } from '@av/map';
import type { Spot } from '@av/pilot';
import { REASONS, sayCall } from '@av/pilot';
import { Fab, IconButton, Svg } from '@av/ui';
import { define } from '../core/run.ts';
import { S, type LaunchPage } from '../core/state.ts';
import { awaited, feed, keepsAreas, kindOf, lookNow } from '../core/world.ts';
import { LivePage } from '../live/LivePage.tsx';
import { nearest } from '../live/live.ts';
import { inSight } from '../map/camera.ts';
import { LayersButton, ReliefButton, ReliefTools } from '../shell/App.tsx';
import { Head } from '../shell/Head.tsx';
import { Nothing } from '../shell/Nothing.tsx';
import { dayHeight, isDeep, isTight, scrollTo } from '../shell/pane.ts';
import type { PaneView } from '../shell/panes.ts';
import { isWide, paneWidth } from '../shell/size.ts';
import { mapStage } from '../map/MapView.tsx';
import { checksChart } from './checks.ts';
import { PlacePage } from './PlacePage.tsx';
import { Reading } from './reading.tsx';
import { Sky } from './Sky.tsx';
import { sounding, throughTheDay } from './sounding.ts';
import { ModelsPage, RunsPage } from './trust.tsx';

const PAGES: readonly (readonly [id: LaunchPage, name: string, say: string])[] = [
  ['sky', 'Sky', 'Lift, cloud and wind by height'],
  ['why', 'Checks', 'Every check, every hour'],
  ['sound', 'Sounding', 'Temperature by height'],
  ['models', 'Models', 'Do the forecasts agree?'],
  ['runs', 'Runs', 'How the forecast changed'],
  ['live', 'Live', 'Measured wind'],
  ['info', 'Place', 'Launch and landing']
];
/** Measured wind only gets a page where somebody measures, or where nobody can tell. */
const pagesOf = (spot: Spot) =>
  PAGES.filter(([id]) => {
    if (id !== 'live') return true;
    const near = nearest(spot, 1);
    return near.state !== 'ready' || near.value.length > 0;
  });

export function LaunchPageBody({ id, spot, w }: { readonly id: LaunchPage; readonly spot: Spot; readonly w: number }) {
  switch (id) {
    case 'sky':
      return <Sky spot={spot} w={w} />;
    case 'why':
      return <Svg of={checksChart(spot, w)} />;
    case 'sound':
      return (
        <>
          <Svg of={sounding(spot, w, isWide() ? 268 : dayHeight())} />
          <Svg of={throughTheDay(spot, w)} />
        </>
      );
    case 'models':
      return <ModelsPage spot={spot} w={w} />;
    case 'runs':
      return <RunsPage spot={spot} w={w} />;
    case 'live':
      return <LivePage spot={spot} w={w} />;
    case 'info':
      return <PlacePage spot={spot} />;
  }
}

function LaunchHead({ spot }: { readonly spot: Spot }) {
  const { call, facts } = lookNow(spot);
  const { verdict, soft, reason } = call;
  const tone = kindOf(call);
  const saved = S.saved.some(one => one.id === spot.id);
  const own = saved && spot.kind === 'pin';
  const { name } = spot;
  if (S.naming)
    return (
      <Head
        tone={tone}
        soft={soft}
        title={
          <input
            data-type="name"
            value={spot.name}
            aria-label="Name of this place"
            autoComplete="off"
            enterKeyHint="done"
          />
        }
      >
        <IconButton act="named" icon="check" label="Done" weight={2.8} />
      </Head>
    );
  return (
    <Head
      tone={tone}
      soft={soft}
      title={name}
      words={name}
      sub={S.words && reason ? REASONS[reason].name : undefined}
      sign={verdict === 'ok' || verdict === 'unknown' ? null : reason && REASONS[reason].icon}
      climb={verdict === 'ok' ? (facts?.climb ?? null) : null}
      act={own ? 'rename' : S.page ? 'page:' : 'page:sky'}
      name={`${name}, ${sayCall(call)}`}
    >
      <IconButton
        act="save"
        icon="star"
        label={!saved ? 'Save' : keepsAreas() ? 'Saved, works without signal' : 'Saved'}
        pressed={saved}
        fill={saved ? 'currentColor' : 'none'}
      />
      <IconButton act="glide" icon="slope" label="Glide from here" />
      <IconButton act="show:share" icon="share" label="Share" />
      {paneWidth() >= 350 && (
        <IconButton
          act="step"
          icon={S.tall ? 'down' : 'up'}
          label={!S.page ? 'The day, by height' : S.tall ? 'Lower' : 'Everything, on the full screen'}
          weight={2.6}
        />
      )}
    </Head>
  );
}

function Launch({ w }: { readonly w: number }) {
  const spot = S.site;
  if (!spot)
    return (
      <>
        <Head tone="plain" title={S.want?.name ?? ' '} words={S.want?.name ?? ''} />
        <Nothing of={S.want && feed().spot(S.want, S.want.name)} />
      </>
    );
  const wait = awaited(spot, !!S.page || isWide());
  if (wait)
    return (
      <>
        <LaunchHead spot={spot} />
        <Nothing of={wait} />
      </>
    );
  if (S.naming && !isWide()) return <LaunchHead spot={spot} />;
  const pages = pagesOf(spot);
  const open = pages.some(([id]) => id === S.page) ? (S.page as LaunchPage) : S.page ? 'sky' : null;
  const deep = isDeep();
  return (
    <>
      <LaunchHead spot={spot} />
      <div class="page-names" role="tablist">
        {pages.map(([id, name, say]) => (
          <button key={id} role="tab" aria-selected={(open ?? 'sky') === id} aria-label={say} data-act={`page:${id}`}>
            {name}
          </button>
        ))}
      </div>
      <div class="story" data-deep={deep ? '' : undefined} data-scroll={deep ? '' : undefined}>
        <section data-section="sky">
          <Sky spot={spot} w={w} />
        </section>
        {deep
          ? pages.slice(1).map(([id]) => (
              <section key={id} data-section={id}>
                <LaunchPageBody id={id} spot={spot} w={w} />
              </section>
            ))
          : open &&
            open !== 'sky' && (
              <section key={open} class="over" data-section={open}>
                <LaunchPageBody id={open} spot={spot} w={w} />
              </section>
            )}
      </div>
      <Reading />
    </>
  );
}

/** The open place has left the screen: an arrow points to it, one tap goes back. */
function Away() {
  const spot = S.site;
  const stage = mapStage();
  if (!spot || !stage || S.naming || S.tall || inSight(spot.at)) return null;
  const [x, y] = stage.at(...spot.at);
  const [w, h] = edges(stage.size);
  const middle = h / 2;
  if (x > 6 && x < w - 6 && y > 6 && y < h - 6) return null;
  const turn = Math.round((Math.atan2(y - middle, x - w / 2) * 180) / Math.PI + 90);
  return (
    <Fab act={`open:${spot.id}`} label={`Back to ${spot.name}`}>
      <Svg
        of={`<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round"><path transform="rotate(${turn} 12 12)" d="M12 19.500V5M5.500 11L12 4.500 18.500 11"/></svg>`}
      />
    </Fab>
  );
}
const Low = () => (
  <>
    <div data-side="left">
      <Away />
    </div>
    {S.tall ? null : (
      <div>
        {!isTight() && (
          <>
            <ReliefTools />
            <ReliefButton />
          </>
        )}
        <LayersButton />
      </div>
    )}
  </>
);

define({
  page(id) {
    const open = (id || null) as LaunchPage | null;
    if (S.pane === 'launch' && open && S.page === open && !S.tall) {
      S.tall = true;
      return;
    } /* the open page, tapped again: all of it */
    const deep = S.pane === 'launch' && S.tall && open;
    S.page = open;
    S.week = false;
    if (!open) S.tall = false;
    else if (deep) scrollTo(open);
  },
  above() {
    S.above = !S.above;
    const { height } = S.map;
    /* the same wind stays on the map: its height moves with the way heights are counted */
    if (!('metres' in height)) return;
    const ground = S.site?.alt ?? 1000;
    S.map.height = S.above
      ? { kind: 'ground', metres: Math.max(100, Math.min(3000, Math.round((height.metres - ground) / 100) * 100)) }
      : { kind: 'sea', metres: Math.max(800, Math.min(3800, Math.round((height.metres + ground) / 100) * 100)) };
  }
});
export const launchPane: PaneView = { Body: Launch, Low };
