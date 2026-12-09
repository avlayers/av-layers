import { expect, it } from 'vitest';
import { classifyForecastDays, outlookDayFigure } from './client-outlook.ts';

/** GFS 168 h: hourly to 24 h, then 3-hourly; the map ends at 72 h. */
const HOURS = [...Array.from({ length: 24 }, (_, i) => i + 1), ...Array.from({ length: 48 }, (_, i) => 27 + i * 3)];
const WEEKDAY: Intl.DateTimeFormatOptions = { timeZone: 'UTC', weekday: 'short' };

function chips(cycle: string, timeZone: string): string {
  const start = Date.parse(`2026-12-09T${cycle}:00:00Z`);
  const frames = HOURS.map(hour => ({ validTime: new Date(start + hour * 3_600_000).toISOString() }));
  return classifyForecastDays(frames, index => HOURS[index]! <= 72, timeZone).map(({ day, kind, map, tail }) => {
    const code = kind === 'map' ? tail.length ? 'M+t' : 'M' : kind === 'outlook' ? map.length ? 'O*' : 'O' : 'drop';
    return `${new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', WEEKDAY).slice(0, 2)} ${code}`;
  }).join(', ');
}

// The plan's table for a Wednesday 9 Dec 2026 run (`O*`: an outlook stub holding night or morning map frames).
const EU = 'We M, Th M, Fr M, Sa O*, Su O, Mo O, Tu O, We drop';
const EU_PART = 'We M, Th M, Fr M, Sa M+t, Su O, Mo O, Tu O, We drop';
const EU_EIGHT = 'We M, Th M, Fr M, Sa M+t, Su O, Mo O, Tu O, We O';
const LATE_STUB = 'Th M, Fr M, Sa M, Su O*, Mo O, Tu O, We O, Th drop';
it.each([
  ['Europe/Zurich', '00', EU], ['Europe/Zurich', '06', EU], ['Europe/Zurich', '12', EU_PART], ['Europe/Zurich', '18', EU_EIGHT],
  ['America/Denver', '00', 'Tu M, We M, Th M, Fr M+t, Sa O, Su O, Mo O, Tu O'],
  ['America/Denver', '06', 'We M, Th M, Fr M, Sa O, Su O, Mo O, Tu O'],
  ['America/Denver', '12', EU], ['America/Denver', '18', EU],
  ['Pacific/Auckland', '00', EU_PART], ['Pacific/Auckland', '06', EU_EIGHT], ['Pacific/Auckland', '12', LATE_STUB], ['Pacific/Auckland', '18', LATE_STUB],
  ['Asia/Kolkata', '00', EU], ['Asia/Kolkata', '06', EU], ['Asia/Kolkata', '12', EU_EIGHT],
  ['Asia/Kolkata', '18', 'Th M, Fr M, Sa M, Su O, Mo O, Tu O, We O']
])('classifies %s %sZ days', (timeZone, cycle, expected) => {
  expect(chips(cycle, timeZone)).toBe(expected);
});

it('is inert when every frame is a map frame', () => {
  const frames = HOURS.map(hour => ({ validTime: new Date(Date.parse('2026-12-09T00:00:00Z') + hour * 3_600_000).toISOString() }));
  const days = classifyForecastDays(frames, () => true, 'Europe/Zurich');
  expect(days.every(day => day.kind === 'map' && !day.tail.length)).toBe(true);
  expect(days.flatMap(day => day.map)).toEqual(frames.map((_, index) => index));
});

it('names an outlook day by its best daylight hour, or storms', () => {
  const at = (hour: number) => Date.parse(`2026-12-12T${String(hour).padStart(2, '0')}:00:00Z`);
  expect(outlookDayFigure([{ validMs: at(3), stars: 5 }, { validMs: at(12), stars: 2.5 }, { validMs: at(15), stars: 1 }], 'UTC')).toBe('about 3 stars');
  expect(outlookDayFigure([{ validMs: at(12), stars: 1.4 }], 'UTC')).toBe('about 1 star');
  expect(outlookDayFigure([{ validMs: at(9), stars: 4 }, { validMs: at(15), stars: 'hazard' }], 'UTC')).toBe('storms');
  expect(outlookDayFigure([{ validMs: at(22), stars: 'hazard' }, { validMs: at(12), stars: null }], 'UTC')).toBe('');
});
