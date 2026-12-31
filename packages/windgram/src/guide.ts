// The Guide's charts: the keys, and the example skies as live Windgrams. The Guide loads this without the point card.

import type { DisplayUnits } from '@av/client';
import { read, type Hour } from '@av/air';
import { polar } from '@av/air/math';
import { noHour } from '@av/charts';
import { skyDay, skyPlace, type Sky } from '@av/charts/skies';
import { facts, xy, type Spot } from '@av/pilot';
import { mountChart, type Cursor, type MountedChart } from './charts.tsx';
import { windgramHeight } from './point-charts.ts';
import { formatFor, LACK, launchVerdict, type ChartView } from './view.ts';
import { soundingKeyMarkup, windgramKeyMarkup } from './windgram-key.ts';
import type { WindgramTheme } from './windgram-theme.ts';

export type { Sky } from '@av/charts/skies';

/** @public Writes the key of a chart into `host`. That of the Meteogram loads with its chart. */
export async function paintKey(host: HTMLElement, kind: 'windgram' | 'sounding' | 'meteogram', units: DisplayUnits, theme: WindgramTheme, southern: boolean): Promise<void> {
  if (kind === 'meteogram') {
    const { meteogramKeyMarkup } = await import('./meteogram.ts');
    host.innerHTML = meteogramKeyMarkup({ precipitation: null, gust: null }, units, southern, theme);
  } else host.innerHTML = kind === 'windgram' ? windgramKeyMarkup(units, theme, southern) : soundingKeyMarkup(units, theme);
}

/** The hours of an example that have a forecast. */
const hoursOf = (sky: Sky) => skyDay(sky).airs.map(({ hour }) => Math.floor(hour.hour));
const nearestIn = (hours: readonly number[], t: number) => hours.reduce((nearest, hour) => Math.abs(hour - t) < Math.abs(nearest - t) ? hour : nearest);
/** An example opens at this hour. */
const OPENS_AT = 14;

/** The view of an example: one day over the hill that all examples have. */
function skyView(sky: Sky, units: DisplayUnits): ChartView {
  const { format, strain } = formatFor(units), day = skyDay(sky), place = skyPlace(sky), { lat, lon } = sky;
  const spot: Spot = { id: sky.id, name: sky.name, area: '', lat, lon, at: xy(lat, lon), alt: place.launch, sectors: [], guessed: false, flat: false, faces: place.faces, kind: 'launch', closed: null };
  const at = hoursOf(sky), known = new Map(day.airs.map(({ hour }, i) => [at[i]!, hour]));
  const hours = Array.from({ length: at.at(-1)! - at[0]! + 1 }, (_, i) => at[0]! + i);
  const hourAt = (t: number): Hour | null => known.get(t) ?? null;
  const ground = day.airs[0]!.hour.ground;
  const airAt = (t: number) => read(hourAt(t) ?? noHour(sky.at, t, ground));
  return {
    spot, place, format, strain, hours, hourAt, airAt, days: [0], zones: [], from: null, datum: 'MSL', atLaunch: launchVerdict, lack: LACK,
    snap: t => nearestIn(at, t),
    clockText: format.clock,
    airOn: () => day,
    dayWith: () => day,
    dayText: () => sky.name,
    factsAt(t) {
      const hour = hourAt(t);
      return hour && facts(hour, spot);
    },
    launchWind(t) {
      const hour = hourAt(t);
      return { wind: hour && hour.u !== null && hour.v !== null ? polar(hour.u, hour.v) : null, gust: hour?.gust ?? null };
    },
  };
}

export interface MountedSky {
  draw(w: number, cap: number, units: DisplayUnits, theme: WindgramTheme): void;
  dispose(): void;
}
/** @public Mounts an example whose hour and height follow the pointer and the keys. */
export function mountSky(host: HTMLElement, status: HTMLElement | null, sky: Sky): MountedSky {
  const cursor: Cursor = { z: null, above: false };
  const at = hoursOf(sky);
  let t = nearestIn(at, OPENS_AT), last: Parameters<MountedSky['draw']> | null = null;
  const pick = (next: number) => { t = next; if (last) draw(...last); };
  const chart: MountedChart = mountChart('windgram', host, () => status, cursor, {
    pick,
    step: delta => pick(at[at.indexOf(t) + delta] ?? t),
    moved: () => { if (last) draw(...last); },
  });
  const draw: MountedSky['draw'] = (...args) => {
    const [w, cap, units, theme] = last = args;
    const view = { ...skyView(sky, units), ...(cursor.above ? { from: skyPlace(sky).launch } : {}) };
    chart.draw({ view, t, shown: { from: 0, span: 1 }, w, h: windgramHeight(w, cap), dark: theme !== 'paper' });
  };
  return { draw, dispose: chart.dispose };
}
