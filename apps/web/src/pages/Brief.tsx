/** The morning briefing: one launch, with words, readable from the back of the room. */
import { REASONS, VERDICTS, type Spot } from '@av/pilot';
import { Icon, Mark, Svg } from '@av/ui';
import { launchBars } from '../core/bars.ts';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf } from '../core/time.ts';
import { awaited, dayLabel, look, U, type Look } from '../core/world.ts';
import { picture } from '../paint/picture.ts';
import { Nothing } from '../parts/Nothing.tsx';
import { limitsName } from '../share/limits.ts';
import { saysOf } from '../share/shot/launch.ts';
import { TimeBar } from '../timebar/TimeBar.tsx';

const Back = ({ size }: { readonly size: number }) => (
  <button class="icon-button" data-act="shut" aria-label="Back">
    <Icon id="back" size={size} weight={2.6} />
  </button>
);
function BriefHead({ spot, look: { call } }: { readonly spot: Spot; readonly look: Look }) {
  const { verdict, soft, reason } = call;
  const isPale = soft && verdict !== 'no';
  const { long, number } = dayLabel(dayOf(S.t));
  const why = reason ? REASONS[reason].name : '';
  return (
    <header class="head" data-tone={verdict} data-soft={isPale ? '' : undefined}>
      <Back size={30} />
      <Mark kind={verdict} size={92} soft={isPale} inverse={!isPale} />
      <div>
        <h1>{VERDICTS[verdict]}</h1>
        <p>{verdict === 'ok' && !reason ? 'All checks pass' : why}</p>
      </div>
      <div>
        <h2>
          {spot.name}, {U().clock(hourOf(S.t))}
        </h2>
        <p>
          {long} {number}, {limitsName()} limits
        </p>
      </div>
    </header>
  );
}
const PICTURE = { wide: 640, narrow: 330, h: 236 };
export function Brief() {
  const spot = S.site;
  if (!spot) return <Back size={26} />;
  const wait = awaited(spot, true);
  if (wait)
    return (
      <div class="brief">
        <Back size={26} />
        <Nothing of={wait} />
      </div>
    );
  const now = look(spot, S.t);
  const w = isWide() ? PICTURE.wide : PICTURE.narrow;
  return (
    <div class="brief">
      <BriefHead spot={spot} look={now} />
      <div class="brief-picture">
        <Svg of={picture(spot, S.t, now, { w, h: PICTURE.h, id: 'brief' })} />
      </div>
      <p class="brief-says">{saysOf(launchBars(spot, dayOf(S.t)))}</p>
      <div class="brief-bar">
        <TimeBar hours="launch" />
      </div>
    </div>
  );
}
