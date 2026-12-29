// Windgram fixtures gallery: every scenario, then every real day, as a one-day chart under display variants chosen from the URL query.

import { resolvedClimbUnit, type ClimbUnit, type DisplayUnits, type UnitSystem } from '@av/client';
import type { SiteForecast } from '../internal-meteo.ts';
import { convectiveCloudBaseM } from '../windgram-clouds.ts';
import { mountWindgram, type WindgramMount } from '../windgram-dom.ts';
import { WINDGRAM_THEMES } from '../windgram-theme.ts';
import { buildWindgramView, type WindgramView } from '../windgram-view.ts';
import { elementFactory } from '../panel-dom.ts';
import { formatGust, formatQuantity, surfaceGustMps } from '../windgram-format.ts';
import { renderWindgramKey } from '../windgram-key.ts';
import { loadRealDay, REAL_DAYS } from './real.ts';
import { SCENARIOS, scenarioForecast, scenarioNote, type Scenario } from './guide-examples.ts';

/** Display axes to compare; the first option of each is the default. */
const VARIANTS = {
  units: ['metric', 'imperial'] as const satisfies readonly UnitSystem[],
  height: ['soaring', 'full'] as const,
  theme: WINDGRAM_THEMES,
};
type Variant = { [K in keyof typeof VARIANTS]: (typeof VARIANTS)[K][number] } & { readonly displayUnits: DisplayUnits };

function readVariant(query: URLSearchParams): Variant {
  const pick = <K extends keyof typeof VARIANTS>(key: K) => {
    const options: readonly string[] = VARIANTS[key];
    const value = query.get(key);
    return (value !== null && options.includes(value) ? value : options[0]) as (typeof VARIANTS)[K][number];
  };
  const units = pick('units');
  const climbParam = query.get('climb');
  const climb: ClimbUnit | undefined = climbParam === 'fpm' ? 'ft/min' : climbParam === 'ms' ? 'm/s' : undefined;
  const windParam = query.get('wunit');
  const wind: 'km/h' | 'mph' | undefined = windParam === 'mph' ? 'mph' : windParam === 'kmh' ? 'km/h' : undefined;
  const displayUnits: DisplayUnits = climb || wind ? { system: units, ...(climb ? { climb } : {}), ...(wind ? { wind } : {}) } : units;
  return { units, height: pick('height'), theme: pick('theme'), displayUnits };
}

/** Computed values at the hour the chart highlights, heights in MSL as on its axis. */
function selectedFacts(view: WindgramView, timeZone: string, units: DisplayUnits): string {
  const hour = view.sourceHours[view.selectedHourIndex];
  if (!hour) return '';
  const msl = (m: number) => `${formatQuantity(m, 'elevation', undefined, units)} MSL`;
  const time = new Date(hour.validAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone });
  const cuBase = convectiveCloudBaseM(hour);
  return [
    `${time}: lift ${hour.mapLift.mslM === null ? 'none' : msl(hour.mapLift.mslM)}`, `w* ${formatQuantity(hour.thermalVelocityMps, 'lift', resolvedClimbUnit(units) === 'm/s' ? 1 : 0, units)}`,
    cuBase === null ? 'no cumulus' : `Cu base ${msl(cuBase)}`,
    `CAPE ${Math.round((hour.surface.capeJkg ?? 0) / 10) * 10} J/kg`,
    `Surface wind ${formatQuantity(hour.surface.windSpeedMps, 'wind', 0, units)}, gust ${formatGust(surfaceGustMps(hour.surface.windGustMps, hour.surface.windSpeedMps), units)}`,
  ].join(' · ');
}

interface GalleryDay { readonly id: string; readonly title: string; readonly note: string; readonly date: string; readonly forecast: SiteForecast; readonly scenario?: Scenario }

export function mountWindgramFixtures(host: HTMLElement): () => void {
  const owner = host.ownerDocument;
  const win = owner.defaultView!;
  const node = elementFactory(owner);
  const days: GalleryDay[] = SCENARIOS.map(scenario => ({ id: scenario.id, title: scenario.title, note: '', date: scenario.date, forecast: scenarioForecast(scenario), scenario }));
  const charts: WindgramMount[] = [], hosts: HTMLElement[] = [], notes: HTMLElement[] = [];
  const card = ({ id, title, note }: GalleryDay) => {
    const section = node('section', 'av-windgram-panel wg-fixture');
    section.id = id;
    const heading = node('h2'), link = node('a', undefined, title), noteEl = node('p', 'wg-fixture-note', note), chartHost = node('div', 'av-windgram-host');
    link.href = `#${id}`;
    heading.append(link);
    section.append(heading, noteEl, node('p', 'wg-fixture-facts'), chartHost);
    notes.push(noteEl);
    hosts.push(chartHost);
    return section;
  };

  const toolbar = node('form', 'wg-fixtures-bar');
  const keyCard = node('div', 'av-windgram-key');
  const key = node('details', 'wg-fixtures-key');
  key.append(node('summary', undefined, 'Chart key'), keyCard);
  const grid = node('div', 'wg-fixtures-grid'), realGrid = node('div', 'wg-fixtures-grid');
  grid.append(...days.map(card));
  const initial = readVariant(new URLSearchParams(win.location.search));
  toolbar.append(...Object.entries(VARIANTS).map(([name, options]) => {
    const label = node('label', undefined, `${name} `), select = node('select');
    select.name = name;
    select.append(...options.map(option => node('option', undefined, option)));
    select.value = initial[name as keyof typeof VARIANTS];
    label.append(select);
    return label;
  }));
  host.replaceChildren(toolbar, key, grid, realGrid);

  /** Redraws every chart in place at its host's current width, keeping focus and scroll. */
  const render = () => {
    const variant = readVariant(new URLSearchParams(win.location.search));
    host.dataset.wgTheme = variant.theme;
    keyCard.innerHTML = renderWindgramKey(variant.displayUnits, { storms: true }, variant.theme);
    days.forEach((day, i) => {
      const chartHost = hosts[i]!, timeZone = day.forecast.site.timeZone;
      if (day.scenario) notes[i]!.textContent = scenarioNote(day.scenario, variant.displayUnits);
      const view = buildWindgramView(day.forecast, {
        unitSystem: variant.displayUnits, timeZone, widthPx: chartHost.clientWidth || 420,
        heightRange: variant.height, hours: { timeZone, dateKey: day.date },
      });
      chartHost.previousElementSibling!.textContent = selectedFacts(view, timeZone, variant.displayUnits);
      const chart = charts[i];
      if (!chart) charts.push(mountWindgram(chartHost, { view, idPrefix: `fx-${day.id}`, theme: variant.theme }));
      else chart.update(view, variant.theme);
    });
  };

  const onChange = () => {
    const prev = new URLSearchParams(win.location.search);
    const query = new URLSearchParams(new FormData(toolbar) as unknown as Record<string, string>);
    if ((prev.get('units') ?? VARIANTS.units[0]) === query.get('units')) {
      for (const extra of ['climb', 'wunit']) {
        const val = prev.get(extra);
        if (val) query.set(extra, val);
      }
    }
    win.history.replaceState(null, '', `?${query}${win.location.hash}`);
    render();
  };
  let width = 0;
  const resize = new win.ResizeObserver(() => {
    const next = hosts[0]!.clientWidth;
    if (next !== width) { width = next; render(); }
  });
  toolbar.addEventListener('change', onChange);
  render();
  resize.observe(grid);
  const hashTarget = () => win.location.hash ? owner.getElementById(decodeURIComponent(win.location.hash.slice(1))) : null;
  const linkedSynthetic = hashTarget();
  linkedSynthetic?.scrollIntoView();
  // Real days load after the synthetic charts draw; they join below them, so nothing above moves.
  let disposed = false;
  void Promise.allSettled(REAL_DAYS.map(async day => ({ ...day, forecast: await loadRealDay(day) }))).then(results => {
    if (disposed) return;
    const real = results.flatMap(result => {
      if (result.status === 'fulfilled') return [result.value];
      console.error(result.reason);
      return [];
    });
    if (!real.length) return;
    days.push(...real);
    realGrid.before(node('h2', 'wg-fixtures-section', 'Real forecasts'));
    realGrid.append(...real.map(card));
    render();
    if (!linkedSynthetic) hashTarget()?.scrollIntoView();
  });
  return () => {
    disposed = true;
    toolbar.removeEventListener('change', onChange);
    resize.disconnect();
    for (const chart of charts) chart.dispose();
    host.replaceChildren();
  };
}
