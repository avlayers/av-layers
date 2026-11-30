// Windgram fixtures gallery: every scenario as a one-day chart, under display variants chosen from the URL query.

import type { UnitSystem } from '@av/client';
import { mountWindgram, type WindgramMount } from '../dom.ts';
import { buildWindgramView } from '../model.ts';
import { adoptPanelStyles, elementFactory } from '../panel-dom.ts';
import { WINDGRAM_FIELD_MODES } from '../windgram-atmosphere.ts';
import { WINDGRAM_CALLOUT_VARIANTS } from '../windgram-callout.ts';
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

/** Renders the gallery into `host` and keeps the chosen variant in the page URL; returns a disposer. */
export function mountWindgramFixtures(host: HTMLElement): () => void {
  const owner = host.ownerDocument;
  const win = owner.defaultView!;
  const node = elementFactory(owner);
  const forecasts = SCENARIOS.map(scenario => ({ scenario, forecast: scenarioForecast(scenario) }));
  adoptPanelStyles(owner);
  let charts: WindgramMount[] = [];

  const toolbar = node('form', 'wg-fixtures-bar');
  const keyCard = node('div', 'av-windgram-key');
  const key = node('details', 'wg-fixtures-key');
  key.append(node('summary', undefined, 'Chart key'), keyCard);
  const grid = node('div', 'wg-fixtures-grid');
  host.replaceChildren(toolbar, key, grid);

  const render = () => {
    const variant = readVariant(new URLSearchParams(win.location.search));
    for (const chart of charts) chart.dispose();
    keyCard.innerHTML = renderWindgramKey(variant.units, false, variant.field);
    charts = [];
    grid.replaceChildren(...forecasts.map(({ scenario }) => {
      const card = node('section', 'av-windgram-panel wg-fixture');
      card.id = scenario.id;
      const title = node('h2'), link = node('a', undefined, scenario.title);
      link.href = `#${scenario.id}`;
      title.append(link);
      card.append(title, node('p', 'wg-fixture-summary', scenario.summary), node('div', 'av-windgram-host'));
      return card;
    }));
    forecasts.forEach(({ scenario, forecast }, i) => {
      const chartHost = grid.children[i]!.querySelector<HTMLElement>('.av-windgram-host')!;
      const view = buildWindgramView(forecast, {
        unitSystem: variant.units, fieldMode: variant.field, timeZone: FIXTURE_SITE.timeZone, widthPx: chartHost.clientWidth || 420,
        compact: true, heightRange: variant.height, hours: { timeZone: FIXTURE_SITE.timeZone, dateKey: scenario.date },
      });
      charts.push(mountWindgram(chartHost, { view, idPrefix: `fx-${scenario.id}`, inspectionMode: 'magnetic', calloutVariant: variant.callout, calloutTrigger: 'interact' }));
    });
    toolbar.replaceChildren(...Object.entries(VARIANTS).map(([name, options]) => {
      const label = node('label', undefined, `${name} `);
      const select = node('select');
      select.name = name;
      select.append(...options.map(option => node('option', undefined, option)));
      select.value = variant[name as keyof Variant];
      label.append(select);
      return label;
    }));
  };

  const onChange = () => {
    const query = new URLSearchParams(new FormData(toolbar) as unknown as Record<string, string>);
    win.history.replaceState(null, '', `?${query}${win.location.hash}`);
    render();
  };
  toolbar.addEventListener('change', onChange);
  render();
  if (win.location.hash) owner.getElementById(decodeURIComponent(win.location.hash.slice(1)))?.scrollIntoView();
  return () => {
    toolbar.removeEventListener('change', onChange);
    for (const chart of charts) chart.dispose();
    host.replaceChildren();
  };
}
