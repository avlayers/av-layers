/** The meteogram: the climb rate, the values that decide the verdict, and the air at launch, for each hour of the day. */
import { checkOf, VERDICTS, type CheckId, type Spot } from '@av/pilot';
import { f } from '@av/sky/math';
import { path } from '@av/sky/svg';
import { assessDay } from '../../core/assessment.ts';
import { format } from '../../core/format.ts';
import { S } from '../../core/state.ts';
import { dayOf } from '../../core/time.ts';
import { chart, failed, hoursOn, nowOn, pill, rowIcon } from '../../paint/chart.ts';
import { EDGE, GUTTER } from '../../paint/sheet.ts';
import { freezingRow, pressureRow, temperatureRow } from './air.ts';
import { lightRow, siteRow, zoneRow } from './place.ts';
import type { Day, MakeRow, Row, Value } from './row.ts';
import { climbRow, cloudRow, rainRow, sightRow } from './sky.ts';
import { aboveRow, shearRow, windRow } from './wind.ts';

const TOP = 4;
/** Between two rows, and from a row to the line below it, px. */
const GAP = 7;
const TO_LINE = 2.5;

/** The row of each check, in the order of the page. Some checks share one. */
const ROWS: Readonly<Record<CheckId, MakeRow>> = {
  site: siteRow,
  light: lightRow,
  wind: windRow,
  gust: windRow,
  cloud: cloudRow,
  sight: sightRow,
  storm: rainRow,
  rain: rainRow,
  shear: shearRow,
  air: zoneRow,
  aloft: aboveRow,
  lee: aboveRow
};
const CHECKS = Object.keys(ROWS) as CheckId[];
/** No check depends on the first row and on the last ones. */
const MAKERS = [climbRow, ...new Set(Object.values(ROWS)), temperatureRow, freezingRow, pressureRow].map(make => ({
  make,
  ids: CHECKS.filter(id => ROWS[id] === make)
}));
type OwnRow = Row & { readonly ids: readonly CheckId[] };

const said = (value: Value): string => value.said ?? ('icon' in value ? '' : value.text);
/** A row for screen readers: `Wind on launch: 12, gusts 18, care`. */
function rowText({ call }: Day['here'], { name, ids, value }: OwnRow): string {
  const verdict = checkOf(call, ids)?.verdict;
  const words = [value && said(value), verdict && VERDICTS[verdict].toLowerCase()].filter(Boolean);
  return words.length ? `${name}: ${words.join(', ')}` : name;
}
export function meteogram(spot: Spot, w: number): string {
  const day = dayOf(S.t);
  const assessments = assessDay(spot, day);
  const now = nowOn(w);
  const here = assessments[now.i]!;
  const input = { spot, midnight: day * 24, assessments, here, w, hours: hoursOn(w) };
  const rows = MAKERS.flatMap(({ make, ids }): OwnRow[] => {
    const row = make(input, ids);
    return row ? [{ ...row, ids }] : [];
  });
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
    const style = { verdict: checkOf(here.call, ids)?.verdict };
    const middle = top + high / 2;
    const number =
      'icon' in value
        ? pill(now.x, middle, now.side, '', { ...style, icon: value.icon })
        : pill(now.x, middle, now.side, value.text, { ...style, ...(value.small ? { small: value.small } : {}) });
    return { art, number };
  });
  return chart(w, y - 2, () => drawn.map(({ art }) => art).join(''), {
    label: `Meteogram at ${format().clock(S.t)}: ${rows.map(row => rowText(here, row)).join('; ')}`,
    over: drawn.map(({ number }) => number).join('')
  });
}
