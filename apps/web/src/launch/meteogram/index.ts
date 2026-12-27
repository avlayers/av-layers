/** The meteogram: the values that decide the verdict, and the air at launch, for each hour of the day. */
import { checkOf, VERDICTS, type CheckId, type Spot } from '@av/pilot';
import { f } from '@av/sky/math';
import { path } from '@av/sky/svg';
import { assessDay } from '../../core/assessment.ts';
import { format } from '../../core/format.ts';
import { S } from '../../core/state.ts';
import { dayOf } from '../../core/time.ts';
import { chart, failed, hoursOn, nowOn, rowIcon } from '../../paint/chart.ts';
import { EDGE, GUTTER } from '../../paint/sheet.ts';
import { freezingRow, pressureRow, temperatureRow } from './air.ts';
import { lightRow, siteRow, zoneRow } from './place.ts';
import type { Day, MakeRow, Row } from './row.ts';
import { cloudRow, rainRow, sightRow } from './sky.ts';
import { valueAt, type Value } from './value.ts';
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
/** No check depends on the last rows. */
const MAKERS = [...new Set(Object.values(ROWS)), temperatureRow, freezingRow, pressureRow].map(make => ({
  make,
  ids: CHECKS.filter(id => ROWS[id] === make)
}));
type OwnRow = Row & { readonly ids: readonly CheckId[] };

const said = (value: Value): string => value.said ?? ('icon' in value ? '' : value.text);
/** A row for screen readers: `Wind at launch, km/h: 12, gusts 18, marginal`. */
function rowText({ call }: Day['here'], { name, unit, ids, value }: OwnRow): string {
  const title = unit ? `${name}, ${unit}` : name;
  const verdict = checkOf(call, ids)?.verdict;
  /* the name of a row without data says why */
  const isBlank = !value && verdict === 'unknown';
  const words = [value && said(value), verdict && !isBlank && VERDICTS[verdict].toLowerCase()].filter(Boolean);
  return words.length ? `${title}: ${words.join(', ')}` : title;
}
export function meteogram(spot: Spot, w: number): string {
  const day = dayOf(S.t);
  const assessments = assessDay(spot, day);
  const { i: now, x } = nowOn(w);
  const here = assessments[now]!;
  const input = { spot, midnight: day * 24, assessments, here, now, w, hours: hoursOn(w) };
  const rows = MAKERS.flatMap(({ make, ids }): OwnRow[] => {
    const row = make(input, ids);
    return row ? [{ ...row, ids }] : [];
  });
  let y = TOP;
  const drawn = rows.map(row => {
    const { high, icon, name, legend, unit, ids, value, base } = row;
    const top = y;
    y += high + GAP;
    const verdict = failed(here.call, ids);
    const art =
      rowIcon(icon, top, high, { name: legend ? `${name}. ${legend}` : name, verdict, under: unit ? [unit] : [] }) +
      row.draw(top) +
      path('row-line', `M${GUTTER} ${f(top + high + TO_LINE)}H${w - EDGE}`);
    const style = { verdict: 'verdict' in row ? row.verdict : checkOf(here.call, ids)?.verdict, w };
    return { art, number: value ? valueAt(x, top + base, value, style) : '' };
  });
  return chart(w, y - 2, () => drawn.map(({ art }) => art).join(''), {
    label: `Meteogram at ${format().clock(S.t)}: ${rows.map(row => rowText(here, row)).join('; ')}`,
    over: drawn.map(({ number }) => number).join('')
  });
}
