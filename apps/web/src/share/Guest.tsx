/** The page of a shared link: the picture, the limits it was checked against, and the way into the app. */
import type { Spot } from '@av/pilot';
import { Button, Icon, Svg } from '@av/ui';
import { stillLoading } from '../core/assessment.ts';
import { missedText, momentText } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { format } from '../core/format.ts';
import { openPane } from '../core/navigation.ts';
import { define } from '../core/run.ts';
import { S } from '../core/state.ts';
import { flyTo } from '../map/camera.ts';
import { PageHead } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import { TimeBar } from '../timebar/TimeBar.tsx';
import { limitsName } from './limits.ts';
import { launchShot, SHOT_W } from './shot/index.ts';

function Note({ of: { ms, missed } }: { readonly of: NonNullable<typeof S.sent> }) {
  return (
    <p class="driver-note">
      <Icon id={missed === null ? 'message' : 'history'} />
      {missed === null ? `Sent ${momentText(ms)}` : `${missedText(missed)}. Showing today`}
    </p>
  );
}
function Picture({ spot }: { readonly spot: Spot }) {
  const wait = stillLoading(spot, true);
  if (wait) return <Nothing of={wait} />;
  return (
    <div class="shot">
      <Svg of={launchShot(spot, S.t, false).svg} />
      <div class="shot-bar" style={{ '--w': `${SHOT_W}px` }}>
        <TimeBar bar="launch" />
      </div>
    </div>
  );
}
function Checked() {
  const { wind, units } = format();
  const { limits } = S;
  return (
    <p class="guest-words">
      Checked against <b>{limitsName()}</b> limits: wind {wind(limits.wind)}, gusts {wind(limits.gust)} {units.wind}.
    </p>
  );
}
const Loading = () => (
  <>
    <PageHead />
    <Nothing of={S.requested && feed().spot(S.requested, S.requested.name)} />
  </>
);
export function Guest() {
  const { site: spot, sent } = S;
  if (!spot || !sent) return <Loading />;
  return (
    <div class="guest" data-scroll>
      <Note of={sent} />
      <Picture spot={spot} />
      <Checked />
      <Button act="guest-open" label="Open the map" tone="strong" wide>
        Open the map
      </Button>
      <Button act="show:guide" label="What the symbols mean" wide>
        What the symbols mean
      </Button>
    </div>
  );
}

/** Least scale of the map at the launch, px per unit. */
const CLOSE = 1.3;
function open(): void {
  openPane('launch');
  if (S.site) flyTo(S.site.at, Math.max(S.map.k, CLOSE));
}
define({ 'guest-open': open });
