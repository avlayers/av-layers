/** A link opened by somebody new: the answer first, the app second. And a link older than its forecast says so before anything else. */
import { Button, Icon, Svg } from '@av/ui';
import { act, define } from '../core/run.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf } from '../core/time.ts';
import { dayLabel, feed, nowT, U } from '../core/world.ts';
import { flyTo } from '../map/camera.ts';
import { PageHead } from '../shell/Head.tsx';
import { Nothing } from '../shell/Nothing.tsx';
import { TimeBar } from '../shell/timebar.tsx';
import { launchShot, limitsName, SHOT_W } from './shot.ts';

const when = (t: number): string =>
  dayOf(t) === dayOf(nowT()) ? `at ${U().clock(hourOf(t))}` : `${dayLabel(dayOf(t)).long}, ${U().clock(hourOf(t))}`;
/** The day it was meant for is over. */
const isOld = (): boolean => !!S.sent && dayOf(S.t) < dayOf(nowT());
export function Guest() {
  const spot = S.site;
  const old = isOld();
  const format = U();
  const { wind, gust } = S.limits;
  if (!spot || !S.sent)
    return (
      <>
        <PageHead />
        <Nothing of={S.want && feed().spot(S.want, S.want.name)} />
      </>
    );
  const faded = old && !S.sent.asSent;
  return (
    <div class="guest" data-scroll>
      <p class="driver-note">
        <Icon id={old ? 'history' : 'message'} size={21} weight={2.1} />
        {old ? `For ${dayLabel(dayOf(S.t)).long}` : `Sent to you ${when(S.sent.t)}`}
      </p>
      <div class="shot" data-faded={faded ? '' : undefined}>
        <Svg of={launchShot(spot, S.t, old).svg} data-look="light" />
        {!old && (
          <div class="shot-bar" style={{ '--w': `${SHOT_W}px` }}>
            <TimeBar hours="launch" />
          </div>
        )}
      </div>
      {!old && (
        <p class="guest-words">
          Checked against <b>{limitsName()}</b> limits: wind {format.wind(wind)}, gusts {format.wind(gust)}{' '}
          {format.units.wind}.
        </p>
      )}
      <Button
        act={old ? 'guest-today' : 'guest-open'}
        label={old ? 'Show the newest forecast' : 'Open the map'}
        tone="strong"
        wide
      >
        {old ? 'Newest forecast' : 'Open the map'}
      </Button>
      {faded ? (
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
const open = (): void => {
  act('shut:all');
  S.pane = 'launch';
  if (S.site) flyTo(S.site.at, Math.max(S.map.k, 1.3));
};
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
