/** The page of a shared link: the picture, the limits it was checked against, the way into the app, and into a maps app. */
import type { Spot } from '@av/pilot';
import { dayOf, dayText, missedMoment, missedText, momentText, nowT, S, siteNow, stillLoading } from '@av/state/view';
import { Button, Icon, Svg } from '@av/ui';
import { forecastStatus } from '../parts/forecast-status.ts';
import { PageHead } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import { InMaps } from '../places/InMaps.tsx';
import { TimeBar } from '../timebar/TimeBar.tsx';
import { limitsText } from './limits.ts';
import './openshared.ts';
import { launchCard, SHOT_W } from './card.ts';
import { paneIcons } from '@av/tokens/pane-icons';

/** `today`, or the day that is shown: after dark the app opens on tomorrow. */
const shownDay = (): string => (dayOf(S.t) === dayOf(nowT()) ? 'today' : dayText(dayOf(S.t)));
function Note({ sent }: { readonly sent: number }) {
  const missed = missedMoment();
  return (
    <p class="pickup-note">
      <Icon id={missed === null ? paneIcons.message : 'history'} />
      {missed === null ? `Sent ${momentText(sent)}` : `${missedText(missed)}. Showing ${shownDay()}`}
    </p>
  );
}
function Picture({ spot }: { readonly spot: Spot }) {
  const wait = stillLoading(spot, true);
  if (wait) return <Nothing of={wait} />;
  return (
    <div class="shot">
      <Svg of={launchCard(spot, S.t)} />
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
      {forecastStatus(spot).problems.map(({ icon, label }) => (
        <p key={label} class="pickup-note" role="status">
          <Icon id={icon} />
          {label}
        </p>
      ))}
      <Picture spot={spot} />
      <Checked />
      <Button act="shared-open" label="Open the map" tone="strong" wide>
        Open the map
      </Button>
      <InMaps at={spot} name={spot.name} />
      <Button act="guide:symbols" label="Symbols" wide>
        Symbols
      </Button>
    </div>
  );
}
