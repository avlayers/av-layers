/** The briefing: one launch in words and large type, for a wall or a projector. */
import { reasonText, VERDICTS, type Spot } from '@av/pilot';
import type { IconSize } from '@av/tokens';
import { Icon, Mark, Svg } from '@av/ui';
import { assess, stillLoading, type Assessment } from '../core/assessment.ts';
import { capital, dayVerdictText } from '../core/bar.ts';
import { launchBars } from '../core/bars.ts';
import { dayLabel } from '../core/clock.ts';
import { format } from '../core/format.ts';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf } from '../core/time.ts';
import { picture } from '../paint/picture.ts';
import { Nothing } from '../parts/Nothing.tsx';
import { limitsText } from '../share/limits.ts';
import { TimeBar } from '../timebar/TimeBar.tsx';

const Back = ({ size = 'lg' }: { readonly size?: IconSize }) => (
  <button class="icon-button" data-act="shut" aria-label="Back">
    <Icon id="back" size={size} bold />
  </button>
);
function BriefHead({ spot, assessment: { call } }: { readonly spot: Spot; readonly assessment: Assessment }) {
  const { verdict, soft } = call;
  const { long, number } = dayLabel(dayOf(S.t));
  return (
    <header class="head" data-tone={verdict} data-soft={soft ? '' : undefined}>
      <Back size="xl" />
      <Mark kind={verdict} size="xl" soft={soft} inverse={!soft} />
      <div>
        <h1>{VERDICTS[verdict]}</h1>
        <p>{reasonText(call)}</p>
      </div>
      <div>
        <h2>
          {spot.name}, {format().clock(hourOf(S.t))}
        </h2>
        <p>
          {long} {number}
        </p>
      </div>
    </header>
  );
}
const PICTURE = { wide: 640, narrow: 330, h: 236 };
export function Brief() {
  const spot = S.site;
  if (!spot) return <Back />;
  const wait = stillLoading(spot, true);
  if (wait)
    return (
      <div class="brief">
        <Back />
        <Nothing of={wait} />
      </div>
    );
  const now = assess(spot, S.t);
  const w = isWide() ? PICTURE.wide : PICTURE.narrow;
  return (
    <div class="brief">
      <BriefHead spot={spot} assessment={now} />
      <div class="brief-picture">
        <Svg of={picture(spot, S.t, now, { w, h: PICTURE.h, id: 'brief' })} />
      </div>
      <p class="brief-day">
        {capital(dayVerdictText(launchBars(spot, dayOf(S.t))))}
        <small>Limits: {limitsText()}</small>
      </p>
      <div class="brief-bar">
        <TimeBar bar="launch" />
      </div>
    </div>
  );
}
