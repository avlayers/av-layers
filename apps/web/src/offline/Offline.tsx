/** The areas that are saved for offline use, with their age and size. */
import { valueOf, type Areas, type SavedArea } from '@av/feed';
import { circle, drawing, placed } from '@av/sky/svg';
import { Blank, Icon, IconButton, Svg } from '@av/ui';
import { clockNow, dayLabel } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { format } from '../core/format.ts';
import { define } from '../core/run.ts';
import { dayOf, hourOf } from '../core/time.ts';
import { PageHead } from '../parts/Head.tsx';
import { megabytes, sizeText } from './size.ts';
import { Thumb } from './Thumb.tsx';

const RING = { width: 34, height: 34, view: [-18, -18, 36, 36] } as const;
/** The progress of a download as a ring. */
const ring = (share: number, stopped: boolean): string =>
  drawing(
    '',
    { ...RING, label: `${Math.round(share * 100)} percent` },
    circle('progress-track', 0, 0, 14) + placed({ turn: -90 }, circle('progress-done', 0, 0, 14, { share, stopped }))
  );

/** The time of the forecast, its number of days, and its size. */
function Details({ made, days, bytes }: SavedArea) {
  const clock = clockNow();
  const t = clock.t(made);
  const isOld = dayOf(t) < dayOf(clock.now);
  return (
    <>
      <span data-old={isOld ? '' : undefined}>
        {isOld && <Icon id="clock" size="xs" />}
        {dayLabel(dayOf(t)).short} {format().clock(hourOf(t))}
      </span>
      {days} d, {sizeText(bytes)}
    </>
  );
}
function Buttons({ id, share, stopped }: SavedArea) {
  if (share >= 1)
    return (
      <>
        <IconButton act={`area-refresh:${id}`} icon="refresh" label="Update" size="md" />
        <IconButton act={`area-drop:${id}`} icon="trash" label="Delete" size="md" />
      </>
    );
  return (
    <>
      {stopped ? (
        <IconButton act={`area-refresh:${id}`} icon="refresh" label="Download stopped. Retry" word="Retry" size="md" />
      ) : (
        <IconButton act={`area-stop:${id}`} icon="close" label="Stop" size="md" />
      )}
      <Svg of={ring(share, stopped)} />
    </>
  );
}
function Area(area: SavedArea) {
  const { name, bytes, share, extent } = area;
  return (
    <div class="line" data-size="tall">
      <Thumb extent={extent} />
      <b>
        {name}
        <small>{share >= 1 ? <Details {...area} /> : `${megabytes(bytes * share)} / ${sizeText(bytes)}`}</small>
      </b>
      <span>
        <Buttons {...area} />
      </span>
    </div>
  );
}
function Usage({ list, room }: Areas) {
  const used = list.reduce((sum, { bytes, share }) => sum + bytes * share, 0);
  return (
    <div class="usage">
      <div>
        {list.map(({ id, bytes }) => (
          <i key={id} style={{ '--w': `${(bytes / room) * 100}%` }} />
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
      <PageHead>{areas && <IconButton act="frame" icon="plus" label="Add area" word="Add" bold />}</PageHead>
      <div data-scroll>
        {areas ? (
          <>
            {areas.list.map(area => (
              <Area key={area.id} {...area} />
            ))}
            <Usage {...areas} />
          </>
        ) : (
          <Blank icon="save" label="Offline areas not available yet" size="pane" />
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
