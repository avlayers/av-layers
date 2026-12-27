/** The page of a shared link: the picture, the limits it was checked against, and the way into the app. */
import type { Spot } from '@av/pilot';
import { Button, Icon, Svg } from '@av/ui';
import { stillLoading } from '../core/assessment.ts';
import { missedMoment, missedText, momentText } from '../core/clock.ts';
import { openPane } from '../core/navigation.ts';
import { siteNow } from '../core/placeat.ts';
import { define } from '../core/run.ts';
import { launchPage, S } from '../core/state.ts';
import { flyTo } from '../map/camera.ts';
import { PageHead } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import { PLACE_SCALE } from '../places/open.ts';
import { TimeBar } from '../timebar/TimeBar.tsx';
import { limitsText } from './limits.ts';
import { launchShot, SHOT_W } from './shot/index.ts';

function Note({ sent }: { readonly sent: number }) {
  const missed = missedMoment();
  return (
    <p class="pickup-note">
      <Icon id={missed === null ? 'message' : 'history'} />
      {missed === null ? `Sent ${momentText(sent)}` : `${missedText(missed)}. Showing today`}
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
        <TimeBar name="shared" />
      </div>
    </div>
  );
}
const Checked = () => (
  <p class="shared-words">
    {S.senderLimits ? "Sender's limits" : 'Your limits'}: {limitsText()}
  </p>
);
const Loading = () => (
  <>
    <PageHead />
    <Nothing of={siteNow()} />
  </>
);
export function Shared() {
  const { site: spot, sent } = S;
  if (!spot || !sent) return <Loading />;
  return (
    <div class="shared" data-scroll>
      <Note sent={sent.ms} />
      <Picture spot={spot} />
      <Checked />
      <Button act="shared-open" label="Open the map" tone="strong" wide>
        Open the map
      </Button>
      <Button act="guide:symbols" label="Symbols" wide>
        Symbols
      </Button>
    </div>
  );
}

/** The launch on the page of the sender. */
function open(): void {
  openPane('launch', { page: launchPage(S) });
  if (S.site) flyTo(S.site.at, Math.max(S.map.k, PLACE_SCALE));
}
define({ 'shared-open': open });
