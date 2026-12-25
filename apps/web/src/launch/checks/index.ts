/** The checks chart: every reason behind the call, for each hour of the day, with the values of the current hour. */
import { lackOf, valueOf, type Airspace, type Landing, type Reading } from '@av/feed';
import { checkOf, limitsOver, VERDICTS, type Spot } from '@av/pilot';
import { f } from '@av/sky/math';
import { group, path, rect, words } from '@av/sky/svg';
import { airspaceAt, zonesOver } from '../../core/airspace.ts';
import { assessDay } from '../../core/assessment.ts';
import { landingAt } from '../../core/forecast.ts';
import { format } from '../../core/format.ts';
import { S } from '../../core/state.ts';
import { dayOf } from '../../core/time.ts';
import { chart, failed, hoursOn, nowOn, pill, rowIcon } from '../../paint/chart.ts';
import { EDGE, GUTTER } from '../../paint/sheet.ts';
import { zoneWords } from '../../paint/zones.ts';
import { blankRow, type Day, type Row, type Value } from './row.ts';
import { climbRow, cloudRow, rainRow } from './sky.ts';
import { launchWind, valleyWind, windAbove, windShear } from './wind.ts';

const TOP = 4;
/** Between two rows, and from a row to the line below it, px. */
const GAP = 7;
const TO_LINE = 2.5;

/** Airspace that starts at the ground. A tap shows it from the side. */
function zoneRow({ w, spot }: Day, zone: Airspace): Row {
  const high = 23;
  const heights = zoneWords(zone, limitsOver(zone, spot.alt), true);
  return {
    high,
    icon: 'air',
    name: zone.name,
    ids: ['air'],
    value: null,
    draw(y) {
      const box = { x: GUTTER, y: y + 1, width: w - EDGE - GUTTER, height: high - 2, round: 5 };
      const line = y + high / 2 + 5;
      const art =
        rect('zone-plate', box, { zone: zone.kind }) +
        words('on-zone', GUTTER + 9, line, zone.name, { size: 'sm' }) +
        words('on-zone', w - EDGE - 9, line, heights, { size: 'sm', anchor: 'end' });
      return group('zone-chip tap', art, { act: `zone:${zone.id}`, hold: `${zone.name} from the side` });
    }
  };
}
function landingRow(day: Day, landing: Reading<Landing | null>): readonly Row[] {
  if (landing.state === 'blank') return [blankRow(day, 'flag', 'Wind at the landing')];
  const field = valueOf(landing);
  return field ? [valleyWind(day, field)] : [];
}
/** Flat ground has no ridge and no valley, but a tow line through the lowest air. */
function rowsOf(day: Day): readonly Row[] {
  const { spot } = day;
  const zone = airspaceAt(spot);
  const landing = landingAt(spot);
  return [
    launchWind(day),
    cloudRow(day),
    rainRow(day),
    ...(spot.flat ? [windShear(day)] : []),
    ...(zone ? [zoneRow(day, zone)] : []),
    ...(lackOf(zonesOver(spot.at))?.state === 'blank' ? [blankRow(day, 'air', 'Airspace')] : []),
    windAbove(day),
    ...(spot.flat ? [] : landingRow(day, landing)),
    climbRow(day)
  ];
}

const said = (value: Value): string => {
  if ('icon' in value) return value.said ?? '';
  return value.text + (value.small ? `, gusts ${value.small}` : '');
};
/** A row for screen readers: `Wind on launch 12, gusts 18, care`. */
function rowText({ call }: Day['here'], { name, ids, value }: Row): string {
  const verdict = checkOf(call, ids);
  return [value ? `${name} ${said(value)}`.trim() : name, verdict && VERDICTS[verdict].toLowerCase()]
    .filter(Boolean)
    .join(', ');
}
export function checksChart(spot: Spot, w: number): string {
  const day = dayOf(S.t);
  const assessments = assessDay(spot, day);
  const now = nowOn(w);
  const here = assessments[now.i]!;
  const rows = rowsOf({ spot, midnight: day * 24, assessments, here, w, hours: hoursOn(w) });
  let y = TOP;
  const drawn = rows.map(row => {
    const { high, icon, name, legend, ids, value } = row;
    const top = y;
    y += high + GAP;
    const verdict = failed(here.call, ids);
    const art =
      rowIcon(icon, top, high, legend ? `${name}. ${legend}` : name, { verdict }) +
      row.draw(top) +
      path('row-line', `M${GUTTER} ${f(top + high + TO_LINE)}H${w - EDGE}`);
    if (!value) return { art, number: '' };
    const style = { verdict: checkOf(here.call, ids) };
    const middle = top + high / 2;
    const number =
      'icon' in value
        ? pill(now.x, middle, now.side, '', { ...style, icon: value.icon })
        : pill(now.x, middle, now.side, value.text, { ...style, ...(value.small ? { small: value.small } : {}) });
    return { art, number };
  });
  return chart(w, y - 2, () => drawn.map(({ art }) => art).join(''), {
    label: `Checks at ${format().clock(S.t)}: ${rows.map(row => rowText(here, row)).join('; ')}`,
    over: drawn.map(({ number }) => number).join('')
  });
}
