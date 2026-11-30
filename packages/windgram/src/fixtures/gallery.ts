// Windgram fixtures gallery: every scenario as a one-day chart, under display variants chosen from the URL query.

import type { UnitSystem } from '@av/client';
import { mountWindgram, type WindgramMount } from '../dom.ts';
import { buildWindgramView, type SiteForecast } from '../model.ts';
import { adoptPanelStyles, elementFactory } from '../panel-dom.ts';
import { WINDGRAM_FIELD_MODES } from '../windgram-atmosphere.ts';
import { WINDGRAM_CALLOUT_VARIANTS } from '../windgram-callout.ts';
import { formatQuantity } from '../windgram-format.ts';
import { renderWindgramKey } from '../windgram-key.ts';
import { SCENARIOS } from './scenarios.ts';
import { FIXTURE_SITE, scenarioForecast } from './sounding.ts';

/** Display axes to compare; the first option of each is the default. Add a theme or style axis here. */
const VARIANTS = {
  field: WINDGRAM_FIELD_MODES,
  units: ['metric', 'imperial'] as const satisfies readonly UnitSystem[],
  height: ['soaring', 'full'] as const,
  callout: WINDGRAM_CALLOUT_VARIANTS,
};
type Variant = { [K in keyof typeof VARIANTS]: (typeof VARIANTS)[K][number] };

function readVariant(query: URLSearchParams): Variant {
  const pick = <K extends keyof Variant>(key: K) => {
    const options: readonly string[] = VARIANTS[key];
    const value = query.get(key);
    return (value !== null && options.includes(value) ? value : options[0]) as Variant[K];
  };
  return { field: pick('field'), units: pick('units'), height: pick('height'), callout: pick('callout') };
}

/** Computed values at the hour of the deepest thermals, so each caption states what the chart draws. */
function peakFacts({ hours }: SiteForecast, units: UnitSystem): string {
  const day = hours.filter(h => h.thermalVelocityMps !== null && h.thermalVelocityMps > 0);
  const peak = day.reduce((best, h) => (h.thermalTopM ?? 0) > (best.thermalTopM ?? 0) ? h : best, day[0] ?? hours[12]!);
  const ground = peak.modelTerrainM ?? 0;
  const height = (m: number | null) => m === null ? '—' : formatQuantity(m - ground, 'elevation', undefined, units);
  const hour = new Date(peak.validAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: FIXTURE_SITE.timeZone });
  return [
    `${hour}: thermal top ${height(peak.thermalTopM)} AGL`, `w* ${formatQuantity(peak.thermalVelocityMps, 'lift', 1, units)}`,
    (peak.cuPotentialM ?? 0) > 0 ? `Cu base ${height(peak.surfaceLclM)} AGL` : 'no cumulus',
    `CAPE ${Math.round(Math.max(...hours.map(h => h.surface.capeJkg ?? 0)) / 10) * 10} J/kg`,
    `10 m wind ${formatQuantity(peak.surface.windSpeedMps, 'wind', 0, units)}, gust ${formatQuantity(peak.surface.windGustMps, 'wind', 0, units)}`,
  ].join(' · ');
}

/** Renders the gallery into `host` and keeps the chosen variant in the page URL; returns a disposer. */
export function mountWindgramFixtures(host: HTMLElement): () => void {
  const owner = host.ownerDocument;
  const win = owner.defaultView!;
  const node = elementFactory(owner);
  const forecasts = SCENARIOS.map(scenario => ({ scenario, forecast: scenarioForecast(scenario) }));
  adoptPanelStyles(owner);
  const charts: WindgramMount[] = [];

  const toolbar = node('form', 'wg-fixtures-bar');
  const keyCard = node('div', 'av-windgram-key');
  const key = node('details', 'wg-fixtures-key');
  key.append(node('summary', undefined, 'Chart key'), keyCard);
  const hosts = forecasts.map(({ scenario }) => {
    const card = node('section', 'av-windgram-panel wg-fixture');
    card.id = scenario.id;
    const title = node('h2'), link = node('a', undefined, scenario.title), chartHost = node('div', 'av-windgram-host');
    link.href = `#${scenario.id}`;
    title.append(link);
    card.append(title, node('p', 'wg-fixture-note', scenario.note), node('p', 'wg-fixture-facts'), chartHost);
    return chartHost;
  });
  const grid = node('div', 'wg-fixtures-grid');
  grid.append(...hosts.map(chartHost => chartHost.parentElement!));
  const initial = readVariant(new URLSearchParams(win.location.search));
  toolbar.append(...Object.entries(VARIANTS).map(([name, options]) => {
    const label = node('label', undefined, `${name} `), select = node('select');
    select.name = name;
    select.append(...options.map(option => node('option', undefined, option)));
    select.value = initial[name as keyof Variant];
    label.append(select);
    return label;
  }));
  host.replaceChildren(toolbar, key, grid);

  /** Redraws every chart in place at its host's current width, keeping focus and scroll. */
  const render = () => {
    const variant = readVariant(new URLSearchParams(win.location.search));
    keyCard.innerHTML = renderWindgramKey(variant.units, false, variant.field);
    forecasts.forEach(({ scenario, forecast }, i) => {
      const chartHost = hosts[i]!;
      chartHost.previousElementSibling!.textContent = peakFacts(forecast, variant.units);
      const view = buildWindgramView(forecast, {
        unitSystem: variant.units, fieldMode: variant.field, timeZone: FIXTURE_SITE.timeZone, widthPx: chartHost.clientWidth || 420,
        compact: true, heightRange: variant.height, hours: { timeZone: FIXTURE_SITE.timeZone, dateKey: scenario.date },
      });
      const chart = charts[i];
      if (!chart) charts.push(mountWindgram(chartHost, { view, idPrefix: `fx-${scenario.id}`, inspectionMode: 'magnetic', calloutVariant: variant.callout, calloutTrigger: 'interact' }));
      else { chart.setCalloutVariant(variant.callout); chart.update(view); }
    });
  };

  const onChange = () => {
    const query = new URLSearchParams(new FormData(toolbar) as unknown as Record<string, string>);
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
  if (win.location.hash) owner.getElementById(decodeURIComponent(win.location.hash.slice(1)))?.scrollIntoView();
  return () => {
    toolbar.removeEventListener('change', onChange);
    resize.disconnect();
    for (const chart of charts) chart.dispose();
    host.replaceChildren();
  };
}
