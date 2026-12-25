/** A link opened by somebody new: the answer first, the app second. And a link older than its forecast says so before anything else. */
import type { Spot } from '@av/pilot';
import { Button, Icon, Svg } from '@av/ui';
import { act, define } from '../core/run.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf } from '../core/time.ts';
import { awaited, clockNow, dayLabel, feed, nowT, U } from '../core/world.ts';
import { flyTo } from '../map/camera.ts';
import { PageHead } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import { TimeBar } from '../timebar/TimeBar.tsx';
import { limitsName } from './limits.ts';
import { launchShot, SHOT_W } from './shot/index.ts';

function when(ms: number): string {
  const t = clockNow().t(ms);
  const clock = U().clock(hourOf(t));
  return dayOf(t) === dayOf(nowT()) ? `at ${clock}` : `${dayLabel(dayOf(t)).long}, ${clock}`;
}
function Note({ isOld, sent }: { readonly isOld: boolean; readonly sent: number }) {
  return (
    <p class="driver-note">
      <Icon id={isOld ? 'history' : 'message'} size={21} weight={2.1} />
      {isOld ? `For ${dayLabel(dayOf(S.t)).long}` : `Sent to you ${when(sent)}`}
    </p>
  );
}
/** The picture as it was sent, or with a bar of its own to look around the day. */
function Picture({
  spot,
  isOld,
  isFaded
}: {
  readonly spot: Spot;
  readonly isOld: boolean;
  readonly isFaded: boolean;
}) {
  const wait = awaited(spot, true);
  if (wait) return <Nothing of={wait} />;
  return (
    <div class="shot" data-faded={isFaded ? '' : undefined}>
      <Svg of={launchShot(spot, S.t, isOld).svg} data-look="light" />
      {!isOld && (
        <div class="shot-bar" style={{ '--w': `${SHOT_W}px` }}>
          <TimeBar hours="launch" />
        </div>
      )}
    </div>
  );
}
function Checked() {
  const { wind, units } = U();
  const { limits } = S;
  return (
    <p class="guest-words">
      Checked against <b>{limitsName()}</b> limits: wind {wind(limits.wind)}, gusts {wind(limits.gust)} {units.wind}.
    </p>
  );
}
const Coming = () => (
  <>
    <PageHead />
    <Nothing of={S.want && feed().spot(S.want, S.want.name)} />
  </>
);
export function Guest() {
  const { site: spot, sent } = S;
  if (!spot || !sent) return <Coming />;
  /* the day it was meant for is over */
  const isOld = dayOf(S.t) < dayOf(nowT());
  const isFaded = isOld && !sent.asSent;
  return (
    <div class="guest" data-scroll>
      <Note isOld={isOld} sent={sent.ms} />
      <Picture spot={spot} isOld={isOld} isFaded={isFaded} />
      {isOld ? (
        <Button act="guest-today" label="Show the newest forecast" tone="strong" wide>
          Newest forecast
        </Button>
      ) : (
        <>
          <Checked />
          <Button act="guest-open" label="Open the map" tone="strong" wide>
            Open the map
          </Button>
        </>
      )}
      {isFaded ? (
        <Button act="guest-sent" label="Show it as it was sent" wide>
          As it was sent
        </Button>
      ) : (
        <Button act="show:guide" label="What the signs mean" wide>
          What the signs mean
        </Button>
      )}
    </div>
  );
}

/** How close the map comes to the launch, pixels per unit. */
const CLOSE = 1.3;
function open(): void {
  act('shut:all');
  S.pane = 'launch';
  if (S.site) flyTo(S.site.at, Math.max(S.map.k, CLOSE));
}
define({
  'guest-open': open,
  'guest-today'() {
    S.t = dayOf(nowT()) * 24 + hourOf(S.t);
    open();
  },
  'guest-sent'() {
    if (S.sent) S.sent = { ...S.sent, asSent: true };
  }
});
