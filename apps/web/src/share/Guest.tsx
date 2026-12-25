/** A link opened by somebody new: the answer first, the app second. */
import type { Spot } from '@av/pilot';
import { Button, Icon, Svg } from '@av/ui';
import { act, define } from '../core/run.ts';
import { S } from '../core/state.ts';
import { awaited, dayText, feed, momentText, U } from '../core/world.ts';
import { flyTo } from '../map/camera.ts';
import { PageHead } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import { TimeBar } from '../timebar/TimeBar.tsx';
import { limitsName } from './limits.ts';
import { launchShot, SHOT_W } from './shot/index.ts';

/** When it was sent, or that the day it was sent for is over. */
function Note({ of: { ms, over } }: { readonly of: NonNullable<typeof S.sent> }) {
  return (
    <p class="driver-note">
      <Icon id={over === null ? 'message' : 'history'} size={21} weight={2.1} />
      {over === null ? `Sent to you: ${momentText(ms)}` : `${dayText(over)} is over. This is today`}
    </p>
  );
}
/** The picture as it was sent, with a bar of its own to look around the day. */
function Picture({ spot }: { readonly spot: Spot }) {
  const wait = awaited(spot, true);
  if (wait) return <Nothing of={wait} />;
  return (
    <div class="shot">
      <Svg of={launchShot(spot, S.t, false).svg} data-look="light" />
      <div class="shot-bar" style={{ '--w': `${SHOT_W}px` }}>
        <TimeBar hours="launch" />
      </div>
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
  return (
    <div class="guest" data-scroll>
      <Note of={sent} />
      <Picture spot={spot} />
      <Checked />
      <Button act="guest-open" label="Open the map" tone="strong" wide>
        Open the map
      </Button>
      <Button act="show:guide" label="What the signs mean" wide>
        What the signs mean
      </Button>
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
define({ 'guest-open': open });
