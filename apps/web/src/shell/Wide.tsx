/** Big screen: the same parts side by side. Left: every launch by day. Middle: the map. Right: what is open. Below: seven days in one line. */
import type { ComponentChildren } from 'preact';
import { REASONS, sayCall } from '@av/pilot';
import { Fab, Icon, IconButton, Svg } from '@av/ui';
import { SevenDays, WeekRow } from '../board/Board.tsx';
import { barsOf, regionBars } from '../core/bars.ts';
import { define } from '../core/run.ts';
import { S } from '../core/state.ts';
import { DAYS, dayOf } from '../core/time.ts';
import { awaited, dayLabel, feed, keepsAreas, kindOf, look, lookNow } from '../core/world.ts';
import { Key } from '../layers/Key.tsx';
import { layersPane } from '../layers/Layers.tsx';
import { WindHeight } from '../layers/WindHeight.tsx';
import { axis } from '../launch/chart.ts';
import { LaunchPageBody } from '../launch/Launch.tsx';
import { Reading } from '../launch/reading.tsx';
import { launchesInView } from '../map/scene.tsx';
import { picture } from '../paint/picture.ts';
import { Credit, pilotIcon, ReliefButton, ReliefTools } from './App.tsx';
import { Head } from './Head.tsx';
import { Nothing } from './Nothing.tsx';
import { paneView } from './panes.ts';
import { frame } from './size.ts';
import { WeekLine } from './weekline.tsx';

const LIST_W = 330;
const SIDE_W = 390;
const PICTURE_H = 150;
function Launches() {
  const day = dayOf(S.t);
  const all = new Map(S.saved.map(spot => [spot.id, spot]));
  const w = LIST_W - 8;
  const from = Math.min(0, day);
  if (S.site) all.set(S.site.id, S.site);
  /* nothing saved yet: what the map shows is a good start */
  if (all.size < 6) for (const { spot } of launchesInView()) if (all.size < 12) all.set(spot.id, spot);
  return (
    <aside class="wide-list">
      <div class="wide-top">
        <Fab act="show:you" icon={pilotIcon()} label="You: limits and settings" />
        <button class="wide-find" data-act="show:find" aria-label="Find">
          <Icon id="search" size={22} weight={2.2} />
        </button>
      </div>
      <div class="wide-days">
        {Array.from({ length: DAYS }, (_, i) => (
          <button key={i} data-act={`day:${from + i}`} aria-current={from + i === day ? 'true' : undefined}>
            {dayLabel(from + i).short}
          </button>
        ))}
      </div>
      <div data-scroll>
        <div class="board-week">
          <b class="wide-map">
            <Icon id="globe" size={20} weight={2.1} />
            This map
          </b>
          <SevenDays
            w={w}
            day={day}
            name="All launches on this map"
            act={i => `day:${i}`}
            bars={i => {
              const bars = regionBars(i);
              return bars.state === 'blank' ? null : barsOf(bars);
            }}
            id="map"
          />
        </div>
        {[...all.values()].map(spot => (
          <div key={spot.id} data-open={spot.id === S.site?.id && S.pane !== 'route' ? '' : undefined}>
            <WeekRow
              spot={spot}
              look={lookNow(spot)}
              bars={null}
              w={w}
              day={day}
              mine={S.saved.some(one => one.id === spot.id) || spot.id === S.site?.id}
            />
          </div>
        ))}
      </div>
    </aside>
  );
}

function LaunchHead({ grown }: { readonly grown: boolean }) {
  const spot = S.site!;
  const { call, facts } = lookNow(spot);
  const { verdict, soft, reason } = call;
  const saved = S.saved.some(one => one.id === spot.id);
  return (
    <Head
      tone={kindOf(call)}
      soft={soft}
      title={spot.name}
      words={spot.name}
      sign={verdict === 'ok' || verdict === 'unknown' ? null : reason && REASONS[reason].icon}
      climb={verdict === 'ok' ? (facts?.climb ?? null) : null}
      name={`${spot.name}, ${sayCall(call)}`}
    >
      <IconButton
        act="save"
        icon="star"
        label={!saved ? 'Save' : keepsAreas() ? 'Saved, works without signal' : 'Saved'}
        pressed={saved}
        fill={saved ? 'currentColor' : 'none'}
      />
      {!grown && <IconButton act="glide" icon="slope" label="Glide from here" />}
      <IconButton act="show:share" icon="share" label="Share" />
      {grown && <IconButton act="show:brief" icon="screen" label="Briefing, to read from the back of the room" />}
      <IconButton act="big" icon={grown ? 'shrink' : 'grow'} label={grown ? 'Back to the map' : 'Every chart'} />
    </Head>
  );
}
const Column = ({ w, children }: { readonly w: number; readonly children: ComponentChildren }) => (
  <div class="wide-column">
    <div data-scroll>{children}</div>
    <Svg of={axis(w)} />
  </div>
);
function Everything() {
  const spot = S.site!;
  const count = frame.w >= 1700 ? 3 : 2;
  const w = Math.floor((frame.w - LIST_W - 1) / count);
  const page = (id: Parameters<typeof LaunchPageBody>[0]['id']) => (
    <section key={id}>
      <LaunchPageBody id={id} spot={spot} w={w} />
    </section>
  );
  return (
    <>
      <LaunchHead grown />
      <div class="wide-columns">
        <Column w={w}>
          {page('sky')}
          {page('why')}
        </Column>
        <Column w={w}>
          {page('sound')}
          {page('models')}
          {count < 3 && page('runs')}
        </Column>
        {count > 2 && (
          <Column w={w}>
            <Svg of={picture(spot, S.t, look(spot, S.t), { w, h: 160, id: 'wide' })} />
            {page('runs')}
            {page('live')}
            {page('info')}
          </Column>
        )}
      </div>
      <Reading />
    </>
  );
}
function Side() {
  const spot = S.site;
  const view = S.pane && S.pane !== 'launch' && S.pane !== 'layers' && S.pane !== 'board' ? paneView(S.pane) : null;
  if (view)
    return (
      <div class="wide-tool" data-scroll>
        <view.Body w={SIDE_W} />
      </div>
    );
  if (!spot)
    return S.want ? (
      <Nothing of={feed().spot(S.want, S.want.name)} />
    ) : (
      <div class="wide-none">
        <Icon id="pin" size={34} weight={1.8} />
      </div>
    );
  if (S.big) return <Everything />;
  const wait = awaited(spot, true);
  const page = (id: Parameters<typeof LaunchPageBody>[0]['id']) => (
    <section key={id}>
      <LaunchPageBody id={id} spot={spot} w={SIDE_W} />
    </section>
  );
  if (wait)
    return (
      <>
        <LaunchHead grown={false} />
        <Nothing of={wait} />
      </>
    );
  return (
    <>
      <LaunchHead grown={false} />
      <Column w={SIDE_W}>
        <Svg of={picture(spot, S.t, look(spot, S.t), { w: SIDE_W, h: PICTURE_H, id: 'wide' })} />
        {page('sky')}
        {page('why')}
        {page('models')}
      </Column>
      <Reading />
    </>
  );
}
export function Wide() {
  const tool = S.pane && ['glide', 'route', 'zone', 'frame'].includes(S.pane) ? paneView(S.pane) : null;
  const Top = tool?.Top;
  const open = S.pane === 'layers';
  const grown = S.big && !tool && S.site !== null;
  return (
    <div class="wide" data-big={grown ? '' : undefined}>
      <Launches />
      <main>
        {Top && <Top />}
        {!Top && (
          <div class="wide-tools">
            <Fab act="near" icon="near" label="Where I am" on={!!S.me} />
            <Fab act="glide" icon="slope" label="Glide: how far from here" />
            <Fab act="route" icon="route" label="Draw a route" />
            <ReliefButton />
            <ReliefTools />
            <Fab act="layers" icon="layers" label="Layers" on={open} />
          </div>
        )}
        {open && (
          <div class="wide-layers">
            <layersPane.Body w={300} />
          </div>
        )}
        <WindHeight />
        <div class="wide-key">
          <Key />
        </div>
        <Credit />
      </main>
      <aside class="wide-side">{<Side />}</aside>
      <WeekLine />
    </div>
  );
}
define({
  big() {
    if (S.site) S.big = !S.big;
  }
});
