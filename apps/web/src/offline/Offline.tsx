/** No signal. What was kept is an area, or a strip along a route, for a few days. Without a connection only that can be shown; everything else is unknown and looks unknown. */
import { valueOf, type Areas, type KeptArea } from '@av/feed';
import { f } from '@av/sky/math';
import { light } from '@av/tokens';
import { Blank, Icon, IconButton, Svg } from '@av/ui';
import { define } from '../core/run.ts';
import { dayOf, hourOf } from '../core/time.ts';
import { clockNow, dayLabel, feed, U } from '../core/world.ts';
import { PageHead } from '../parts/Head.tsx';
import { megabytes, sizeText } from './size.ts';
import { Thumb } from './Thumb.tsx';

const BLUES = [light.plan, '#7ba4ee', '#123a8c', '#afc9f6'];
/** Length of the ring, in its own units. */
const ROUND = 88;
const ring = (share: number, isStopped: boolean): string =>
  `<svg width="34" height="34" viewBox="0 0 36 36" fill="none" stroke-width="5" role="img" aria-label="${Math.round(share * 100)} percent"><circle cx="18" cy="18" r="14" stroke="var(--wm-line)"/><circle cx="18" cy="18" r="14" stroke="${isStopped ? light.care : light.plan}" stroke-dasharray="${f(share * ROUND)} 100" stroke-linecap="round" transform="rotate(-90 18 18)"/></svg>`;

/** When its forecast was made, how long it lasts and how much room it takes. */
function Whole({ made, days, bytes }: KeptArea) {
  const clock = clockNow();
  const t = clock.t(made);
  const isOld = dayOf(t) < dayOf(clock.now);
  return (
    <>
      <span data-old={isOld ? '' : undefined}>
        {isOld && <Icon id="clock" size={14} weight={2.6} />}
        {dayLabel(dayOf(t)).short} {U().clock(hourOf(t))}
      </span>
      {days} d, {sizeText(bytes)}
    </>
  );
}
function Buttons({ id, share, stopped }: KeptArea) {
  if (share >= 1)
    return (
      <>
        <IconButton act={`area-refresh:${id}`} icon="loop" label="Update now" size={22} />
        <IconButton act={`area-drop:${id}`} icon="trash" label="Delete" size={22} weight={2} />
      </>
    );
  return (
    <>
      {stopped ? (
        <IconButton act={`area-refresh:${id}`} icon="loop" label="Stopped. Try again" size={22} />
      ) : (
        <IconButton act={`area-stop:${id}`} icon="close" label="Stop" size={20} />
      )}
      <Svg of={ring(share, stopped)} />
    </>
  );
}
function Area(area: KeptArea) {
  const { name, bytes, share, extent } = area;
  return (
    <div class="line" data-size="tall">
      <Thumb extent={extent} />
      <b>
        {name}
        <small>{share >= 1 ? <Whole {...area} /> : `${megabytes(bytes * share)} / ${sizeText(bytes)}`}</small>
      </b>
      <span>
        <Buttons {...area} />
      </span>
    </div>
  );
}
function Room({ list, room }: Areas) {
  const used = list.reduce((sum, { bytes, share }) => sum + bytes * share, 0);
  return (
    <div class="room">
      <div>
        {list.map(({ id, bytes }, i) => (
          <i key={id} style={{ '--w': `${(bytes / room) * 100}%`, '--c': BLUES[i % BLUES.length]! }} />
        ))}
      </div>
      <p>
        <span>{sizeText(used)}</span>
        <span>{sizeText(room)}</span>
      </p>
    </div>
  );
}
export function Offline() {
  const areas = valueOf(feed().areas());
  return (
    <>
      <PageHead title="">
        {areas && <IconButton act="frame" icon="plus" label="Save another area" weight={2.6} />}
      </PageHead>
      <div data-scroll>
        {areas ? (
          <>
            {areas.list.map(area => (
              <Area key={area.id} {...area} />
            ))}
            <Room {...areas} />
          </>
        ) : (
          <Blank icon="save" label="Saving areas for no signal is on its way" size="pane" />
        )}
      </div>
    </>
  );
}
define({
  'area-refresh': id => valueOf(feed().areas())?.refresh(id),
  'area-stop': id => valueOf(feed().areas())?.stop(id),
  'area-drop': id => valueOf(feed().areas())?.drop(id)
});
