/** The morning briefing: one launch, with words, readable from the back of the room. */
import { REASONS, VERDICTS } from '@av/pilot';
import { Icon, Mark, Svg } from '@av/ui';
import { launchBars } from '../core/bars.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf } from '../core/time.ts';
import { dayLabel, look, U } from '../core/world.ts';
import { picture } from '../paint/picture.ts';
import { isWide } from '../shell/size.ts';
import { TimeBar } from '../shell/timebar.tsx';
import { limitsName, saysOf } from '../share/shot.ts';

export function Brief() {
  const spot = S.site;
  if (!spot)
    return (
      <button class="icon-button" data-act="shut" aria-label="Back">
        <Icon id="back" size={26} weight={2.6} />
      </button>
    );
  const now = look(spot, S.t);
  const { verdict, soft, reason } = now.call;
  const pale = soft && verdict !== 'no';
  const day = dayLabel(dayOf(S.t));
  return (
    <div class="brief">
      <header class="head" data-tone={verdict} data-soft={pale ? '' : undefined}>
        <button class="icon-button" data-act="shut" aria-label="Back">
          <Icon id="back" size={30} weight={2.6} />
        </button>
        <Mark kind={verdict} size={92} soft={pale} inverse={!pale} />
        <div>
          <h1>{VERDICTS[verdict]}</h1>
          <p>{reason ? REASONS[reason].name : verdict === 'ok' ? 'All checks pass' : ''}</p>
        </div>
        <div>
          <h2>
            {spot.name}, {U().clock(hourOf(S.t))}
          </h2>
          <p>
            {day.long} {day.number}, {limitsName()} limits
          </p>
        </div>
      </header>
      <div class="brief-picture">
        <Svg of={picture(spot, S.t, now, { w: isWide() ? 640 : 330, h: 236, id: 'brief' })} />
      </div>
      <p class="brief-says">{saysOf(launchBars(spot, dayOf(S.t)))}</p>
      <div class="brief-bar">
        <TimeBar hours="launch" />
      </div>
    </div>
  );
}
