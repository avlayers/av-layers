/** Lazy XC route finder page (`fai`, `flat`, `oar`, `open`) in the Route pane. */
import { FORECAST_CUT_CAUSES } from '@av/contracts/xc-causes';
import {
  type Reading,
  type XcEstimate,
  type XcMode,
  type XcTask,
  type XcUnflyableCause,
  type XcUnflyableDetail
} from '@av/feed';
import { callText, type Format } from '@av/pilot';
import {
  CLEARANCE,
  clockNow,
  format,
  isOnline,
  isSameLine,
  isSavingData,
  isWide,
  S,
  XC_WING_OPTIONS,
  type Command
} from '@av/state/view';
import type { IconRef } from '@av/tokens/icons';
import { Blank, Icon, Mark, Segments, Svg, Toggle } from '@av/ui';
import { useEffect, useRef } from 'preact/hooks';
import { useLoadedRows } from '../parts/loadedRows.ts';
import type { NamedStanding } from './selection.ts';
import { verdictAlong } from './flight.ts';
import { thumb } from './Saved.tsx';
import { callOf, heading, isActiveEstimate, rowsOf, startClock, xcSearch } from './xc.ts';
import { XcWait } from './XcWait.tsx';
import { paneIcons } from '@av/tokens/pane-icons';

const XC_WINDOWS = [
  { value: 'hour', show: 'Hour' },
  { value: 'day', show: 'Day' }
] as const;
const MODE_META: Readonly<Record<XcMode, readonly [string, string]>> = {
  fai: ['Δ', 'FAI triangle'],
  flat: ['▽', 'Flat triangle'],
  oar: ['⇄', 'Out & return'],
  open: ['→', 'Open distance']
};
/** Its sign and name, and for a hazard its name along the way. */
type CauseRow = readonly [IconRef, string, string?];
const UNFLYABLE_CAUSE: Readonly<Record<XcUnflyableCause, CauseRow>> = {
  'airspace-surface': ['air', 'Airspace', 'Airspace'],
  'airspace-ceiling': ['air', 'Airspace', 'Airspace'],
  storm: ['storm', 'Thunderstorm', 'Storms'],
  rain: ['rain', 'Rain', 'Rain'],
  'low-cloud': ['cloud', 'Low cloud', 'Low cloud'],
  gusts: ['gust', 'Gusts', 'Gusts'],
  'wind-aloft': ['aloft', 'Wind aloft', 'Wind aloft'],
  hazard: [paneIcons.hazard, 'Hazard at start', 'Hazard'],
  'low-top': ['top', 'Low top'],
  'no-lift': ['sink', 'No lift'],
  'no-route': ['route', 'No XC route'],
  unavailable: ['help', 'No forecast'],
  'outside-domain': ['globe', 'Outside coverage'],
  'no-daylight': ['moon', 'Night']
};

function taskNotes(t: XcTask, ends: string | null): readonly (readonly [IconRef, string])[] {
  const out: (readonly [IconRef, string])[] = [];
  if (t.dangerAirspace) out.push([paneIcons.hazard, t.windAdvisory ? 'Danger · Windy' : 'Danger']);
  else if (t.windAdvisory) out.push(['wind', 'Windy']);
  if (t.domainClipped) out.push(['globe', 'Model edge']);
  if (ends) out.push(['clock', ends]);
  else if (!t.robustLate30m) out.push(['clock', 'Tight window']);
  return out;
}

function detailLabel(d: XcUnflyableDetail, fallback: string, fmt: Format, agl: boolean): string {
  if (d.scope === 'corridor') return fallback;
  if (d.cause === 'airspace-ceiling') {
    if (d.flightLevel !== undefined) return `Airspace FL${d.flightLevel}`;
    if (d.ceilingM !== undefined) {
      let datum = '';
      if (d.ceilingDatum === 'AGL') datum = ' AGL';
      else if (agl) datum = ' MSL';
      return `Airspace ${fmt.altitude(d.ceilingM)}${datum}`;
    }
  }
  if (d.windMps) {
    if (d.cause === 'gusts') return `Gusts ${fmt.gust(d.windMps)} ${fmt.units.wind}`;
    if (d.cause === 'wind-aloft') return `Wind aloft ${fmt.wind(d.windMps)} ${fmt.units.wind}`;
  }
  return fallback;
}

function unflyableBlank(
  { unflyableReason: why, unflyableDetail: d }: Pick<XcEstimate, 'unflyableReason' | 'unflyableDetail'>,
  fmt: Format,
  clock: ReturnType<typeof clockNow>,
  agl: boolean,
  ends: string | null
): readonly [IconRef, string, undefined, 'no'?] {
  const cause: XcUnflyableCause = d?.cause ?? why ?? 'unavailable';
  if (ends && FORECAST_CUT_CAUSES.has(cause)) return ['clock', ends, undefined];
  const [icon, base, near] = UNFLYABLE_CAUSE[cause];
  const fallback = d?.scope === 'corridor' && near ? `${near} nearby` : base;
  const text = d ? detailLabel(d, fallback, fmt, agl) : fallback;
  const ms = Date.parse(d?.validTime ?? '');
  const label = Number.isFinite(ms) ? `${text} · ${fmt.clock(clock.t(ms))}` : text;
  return [icon, label, undefined, near ? 'no' : undefined];
}

const tileBlank = (icon: IconRef, label: string, retry?: Command, verdict?: 'no') => (
  <div class="wave-blank" role={retry ? undefined : 'status'}>
    <Blank size="tile" icon={icon} label={label} {...(retry && { retry })} {...(verdict && { verdict })} />
  </div>
);
const labelOf = (...parts: readonly (string | false | undefined)[]) => parts.filter(Boolean).join(', ');
const noteChip = ([id, text]: readonly [IconRef, string]) => (
  <small key={id}>
    <Icon id={id} size="xs" /> {text}
  </small>
);

function finderBody(
  r: Reading<XcEstimate>,
  fromName: string | false | undefined,
  origin: NamedStanding | null,
  isLoaded: (row: number) => boolean | undefined
) {
  if (!isOnline() || r.state === 'loading') return <XcWait />;
  if (r.state === 'blank') {
    if (r.why === 'offline') return <XcWait online={false} />;
    return r.why === 'failed' || r.why === 'preparing'
      ? tileBlank('off', 'Not loaded', 'retry')
      : tileBlank('help', 'No data');
  }
  const fmt = format();
  const c = startClock(origin);
  const { controlled, routes } = r.value;
  const endsMs = r.value.forecastEndsMs;
  const ends = endsMs === undefined ? null : `Forecast ends ${fmt.clock(c.t(endsMs))}`;
  if (!routes.length) return tileBlank(...unflyableBlank(r.value, fmt, c, S.above || Boolean(origin?.isTow), ends));
  const active = isActiveEstimate(r.value);
  const { clock, wind, units } = fmt;
  return rowsOf(r.value).map(([m, rank, task], row) => {
    const [glyph, name] = MODE_META[m];
    const notes = task ? taskNotes(task, ends) : [];
    const head = (
      <b>
        <span aria-hidden="true">{glyph}</span> {!rank && name}
        {notes.map(noteChip)}
      </b>
    );
    if (!task)
      return (
        <button key={m} class="xc-task" disabled aria-label={labelOf(name, 'unavailable', fromName)}>
          <span>{head}</span>
          <span aria-hidden="true">—</span>
        </button>
      );
    const id = rank ? (`${m}.${rank}` as const) : m;
    const dist = fmt.distance(task.metres);
    const pts = `${Math.round(task.xcPoints)} pt`;
    const line = task.turnpoints.map(tp => tp.at);
    const sub = `${clock(c.t(task.startMs))}–${clock(c.t(task.arrivalMs))} · ${wind(task.averageSpeedMps)} ${units.wind}`;
    const pressed =
      active && (!S.route.suggestedMode || S.route.suggestedMode === m) && isSameLine(S.route.points, line);
    const call = pressed ? verdictAlong(S.route.points) : callOf(r.value, task, isLoaded(row));
    // A different task can take this rank between pointer down and click. Replace the button with it.
    return (
      <button
        key={[id, task.startMs, controlled, ...line].join(':')}
        class="xc-task"
        data-act={`route-xc:${id}`}
        aria-pressed={pressed}
        aria-label={labelOf(
          name,
          sub,
          controlled && CLEARANCE,
          dist,
          pts,
          heading(task),
          ...notes.map(([, text]) => text),
          callText(call),
          fromName
        )}
      >
        <Svg of={thumb(line)} />
        <span>
          {head}
          <small>{sub}</small>
          {controlled && <small>{CLEARANCE}</small>}
        </span>
        <span>
          <strong>{dist}</strong>
          <small>{pts}</small>
        </span>
        {/* a question mark while it loads, because a row without a mark looks like a good one */}
        <Mark kind={call.verdict} soft={call.soft} />
      </button>
    );
  });
}

/** Least height of a row, px. */
const ROW_H = 54;
/** The controls above the list take the height of this many rows. */
const CONTROLS = 2;
const INCLUDE = 'Include controlled airspace';
export function XcFinder() {
  const { list: rows, isLoaded } = useLoadedRows(ROW_H);
  /* marks that are loaded stay when the connection gets slow */
  const isSaving = useRef(true);
  isSaving.current &&= isSavingData();
  /* A wide screen scrolls the whole pane, and with it the verdict. */
  useEffect(() => {
    if (!isWide()) rows.current?.querySelector('.xc-task[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [rows]);
  const result = xcSearch();
  if (!result) return <XcWait />;
  const { origin, inView, estimate } = result;
  return (
    <div class="rows" data-scroll ref={rows}>
      <div class="xc-wing">
        <Segments act={polar => `xc-polar:${polar}`} label="Wing class" value={S.xc.polar} options={XC_WING_OPTIONS} />
        <Segments act={window => `xc-start:${window}`} label="Start window" value={S.xc.start} options={XC_WINDOWS} />
      </div>
      <div class="xc-wing">
        <Toggle act="xc-controlled" label={INCLUDE} on={!!S.route.includeControlled}>
          {INCLUDE}
        </Toggle>
      </div>
      {finderBody(estimate, !inView && origin?.name, origin, row =>
        isSaving.current ? undefined : isLoaded(row + CONTROLS)
      )}
    </div>
  );
}
