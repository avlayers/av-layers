/** The areas that are saved for offline use: their state, age and size, and the storage and update setting. */
import { useRef, useState } from 'preact/hooks';
import type { Areas, SavedArea, SyncPolicy } from '@av/feed';
import { iosBrowserTab } from '@av/packs/keep';
import { circle, drawing, placed } from '@av/sky/svg';
import { clockNow, dayLabel, dayOf, format } from '@av/state';
import { Blank, Button, Icon, IconButton, Loading, Segments, Sign, Svg, Word } from '@av/ui';
import { PageHead } from '../parts/Head.tsx';
import { GoLine, Row } from '../parts/Line.tsx';
import { areasNow, areasReading } from './areas.ts';
import { sidesText, sizeText } from './size.ts';
import { Thumb } from './Thumb.tsx';

const RING = { width: 34, height: 34, view: [-18, -18, 36, 36] } as const;
/** A download as a ring: its share, or a pulse while it waits. */
const ring = (share: number | null): string =>
  drawing(
    'progress',
    { ...RING, label: share === null ? 'Waiting' : `${Math.round(share * 100)} percent` },
    circle('progress-track', 0, 0, 14) +
      (share === null ? '' : placed({ turn: -90 }, circle('progress-done', 0, 0, 14, { share }))),
    { wait: share === null }
  );

/** The time of the newest held forecast, marked old once its last hour passed or it was kept past its run. */
function Age({ made, until, cycle, retained }: SavedArea) {
  if (made === null) return null;
  const clock = clockNow();
  const t = clock.t(made);
  const isOld = retained || (until !== null && until <= clock.ms(clock.now));
  return (
    <span data-old={isOld ? '' : undefined}>
      {isOld && <Icon id="clock" size="xs" />}
      {dayLabel(dayOf(t)).short} {format().clock(t)}
      {cycle && ` ${cycle}`}
    </span>
  );
}
const FOLLOWS = {
  launch: { icon: 'star', name: 'Saved launch' },
  route: { icon: 'route', name: 'Kept route' }
} as const;
const windgrams = (count: number): string | null => (count ? `${count} Windgram${count === 1 ? '' : 's'}` : null);
const route = (days: SavedArea['routeDays']): string => (days?.held ? `Route ${days.held} d` : 'No route');
function Details(area: SavedArea) {
  const { extent, routeDays, map, status } = area;
  const size = 'box' in extent ? sidesText(extent.box) : route(routeDays);
  const count = windgrams(area.windgrams);
  return (
    <small>
      <span>{size}</span>
      {count && <span>{count}</span>}
      {status === 'stopped' && <span data-care="">Stopped</span>}
      <Age {...area} />
      {/* a download stores the map last */}
      {!map && (status === 'whole' || status === 'stopped') && (
        <span data-care="">
          <Icon id="layers" size="xs" />
          No map
        </span>
      )}
    </small>
  );
}
function State({ id, status, progress }: SavedArea) {
  if (status === 'whole') return <IconButton act={`area-refresh:${id}`} icon="refresh" label="Update" size="md" />;
  if (status === 'stopped') return <IconButton act="area-retry" icon="play" label="Retry" size="md" />;
  return (
    <>
      {status === 'active' && <IconButton act="area-stop" icon="close" label="Stop" size="md" />}
      <Svg of={ring(status === 'active' ? (progress ?? 0) : null)} />
    </>
  );
}
/** Deleted areas download again only by hand, so the trash asks first and a second button deletes in place of the state. */
function Controls(area: SavedArea) {
  const [isAsked, ask] = useState(false);
  const { id, follows } = area;
  if (follows)
    return (
      <>
        <State {...area} />
        <Sign icon={FOLLOWS[follows].icon} name="" more={FOLLOWS[follows].name} />
      </>
    );
  return (
    <>
      {isAsked ? (
        <Button act={`area-drop:${id}`} label="Delete" tone="strong">
          Delete
        </Button>
      ) : (
        <State {...area} />
      )}
      {/* eslint-disable-next-line av/views -- asks again within this row, which no command needs to know */}
      <button class="icon-button" type="button" aria-label={isAsked ? 'Keep' : 'Delete'} onClick={() => ask(!isAsked)}>
        <Icon id={isAsked ? 'undo' : 'trash'} size="md" />
        <Word is={isAsked ? 'Keep' : 'Delete'} />
      </button>
    </>
  );
}
function Area(area: SavedArea) {
  const { name, extent } = area;
  return (
    <div class="line" data-size="tall">
      <Thumb extent={extent} />
      <b>
        {name}
        <Details {...area} />
      </b>
      <span>
        <Controls {...area} />
      </span>
    </div>
  );
}
function Storage({ room, used, persisted, full }: Areas) {
  return (
    <div class="usage">
      {room !== null && used !== null && (
        <div>
          <i style={{ '--w': `${Math.min(1, used / room) * 100}%` }} />
        </div>
      )}
      <p>
        <span>{used !== null && sizeText(used)}</span>
        {persisted === false && <span data-care="">Temporary</span>}
        {full && <span data-care="">Storage full</span>}
        <span>{room !== null && sizeText(room)}</span>
      </p>
    </div>
  );
}
function Policy({ policy, knowsWifi }: Areas) {
  const options: { readonly value: SyncPolicy; readonly show: string }[] = [
    { value: 'manual', show: 'Manual' },
    ...(knowsWifi ? [{ value: 'wifi' as const, show: 'Wi-Fi' }] : []),
    { value: 'any', show: 'Any' }
  ];
  return (
    <Row name="Auto update">
      <Segments
        act={value => `area-policy:${value}`}
        label="Auto update"
        value={policy === 'wifi' && !knowsWifi ? 'manual' : policy}
        options={options}
      />
    </Row>
  );
}
/** The list keeps its order while the page is open, so a row does not move under a finger. New areas come first. */
function useFrozen(list: readonly SavedArea[]): readonly SavedArea[] {
  const order = useRef<readonly string[]>(list.map(({ id }) => id));
  const place = (id: string): number => order.current.indexOf(id);
  return [...list].sort((a, b) => place(a.id) - place(b.id));
}
function List(areas: Areas) {
  const list = useFrozen(areas.list);
  return (
    <>
      {list.map(area => (
        <Area key={area.id} {...area} />
      ))}
      <Storage {...areas} />
      <Policy {...areas} />
    </>
  );
}
function Missing() {
  const reading = areasReading();
  if (reading.state === 'loading') return <Loading label="Loading" />;
  if (reading.state === 'blank' && reading.why === 'unserved')
    return <Blank icon="save" label="Offline areas not available yet" size="pane" />;
  return <Blank icon="off" label="Couldn't read offline areas" retry="retry" size="pane" />;
}
export function Offline() {
  const areas = areasNow();
  return (
    <>
      <PageHead>{areas && <IconButton act="frame" icon="plus" label="Add area" word="Add" bold />}</PageHead>
      <div data-scroll>
        {iosBrowserTab() && <GoLine act="show:install" icon="phone" name="Add to Home Screen" />}
        {areas ? <List {...areas} /> : <Missing />}
      </div>
    </>
  );
}
