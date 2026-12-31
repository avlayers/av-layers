import { useState } from 'preact/hooks';
import type { GeoPoint } from '@av/client';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import type { PreviewStore } from '../../stores/app-store';
import { formatModelResolutionKm, modelRegionSubtitle } from './topbar-model';
import { AirspaceCredit } from '../airspace/airspace-credit';

const REPO = 'https://github.com/avlayers/av-layers';
/** The deployed commit; empty in a dev server. */
const revision = (): string => document.querySelector<HTMLMetaElement>('meta[name="build-deployment"]')?.content.replace(/^%.*/, '') ?? '';

/** The view at report time. Null fields keep their URL values. */
export interface ReportView {
  readonly model: string | null;
  readonly run: string | null;
  readonly time: string | null;
  readonly point?: GeoPoint | null;
}

export function reportView({ forecast, point }: Pick<PreviewStore['view'], 'forecast' | 'point'>): ReportView {
  const { build, selectedFrame } = forecast.value;
  return {
    model: build?.manifest.model ?? null,
    run: build?.manifest.buildId ?? null,
    point: point.value.open ? point.value.at : null,
    time: build?.manifest.frames.find(frame => frame.id === selectedFrame)?.validTime ?? null
  };
}

type ReportTemplate = 'bug.yml' | 'forecast.yml';

const REPORT_QUERY_ALLOWLIST: Record<ReportTemplate, readonly string[]> = {
  'bug.yml': ['model', 'run', 't', 'layer', 'ref', 'units', 'theme'],
  'forecast.yml': ['lat', 'lon', 'z', 'model', 'run', 't', 'layer', 'ref']
};

/** A GitHub issue form filled with the allowlisted view on screen, read at the press so it is the view the pilot reports. */
function reportUrl(template: ReportTemplate, view: ReportView): string {
  const link = new URL(location.href);
  const current = new URLSearchParams(link.search);
  link.search = '';
  link.hash = '';
  const overrides: Partial<Record<string, string | null>> = { model: view.model, run: view.run, t: view.time };
  if (template === 'forecast.yml' && view.point) {
    overrides.lat = view.point.lat.toFixed(4);
    overrides.lon = view.point.lon.toFixed(4);
  }
  for (const key of REPORT_QUERY_ALLOWLIST[template]) {
    const value = overrides[key] || current.get(key);
    if (value) link.searchParams.set(key, value);
  }
  return `${REPO}/issues/new?${new URLSearchParams({ template, link: link.href, version: revision() })}`;
}

const link = (href: string, text: string) => <a href={href} target="_blank" rel="noopener">{text}</a>;

/** The About rows in Settings: models and their grids, sources, privacy, reports and source code. Loaded on first open. */
export function About({ view, onClearLocation }: { view: () => ReportView; onClearLocation?: () => void }) {
  const [cleared, setCleared] = useState(false);
  // Set on every way a link opens (click, middle click, long press), so each carries the view.
  const reportLink = (template: ReportTemplate, text: string) => {
    const h = (event: Event) => { (event.currentTarget as HTMLAnchorElement).href = reportUrl(template, view()); };
    return <a href={REPO} target="_blank" rel="noopener" onPointerDown={h} onFocus={h} onClick={h}>{text}</a>;
  };
  return (
    <div class="about">
      <table class="about-models">
        <tbody>
          {MODEL_OPTIONS.map(option => (
            <tr key={option.modelId}>
              <th scope="row">{option.label}</th>
              <td>{modelRegionSubtitle(option.modelId)}</td>
              <td>{formatModelResolutionKm(option.modelId)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl class="about-sources">
        <dt>Forecast</dt>
        <dd>{link('https://www.noaa.gov/', 'NOAA')} · {link('https://opendata.dwd.de/', 'DWD')} · {link('https://opendata.meteoswiss.ch/', 'MeteoSwiss')} · {link('https://eccc-msc.github.io/open-data/', 'ECCC')} · {link('https://www2.mmm.ucar.edu/wrf/users/', 'WRF')}</dd>
        <dt>Map</dt>
        <dd>{link('https://www.openstreetmap.org/copyright', 'OpenStreetMap')} · {link('https://openfreemap.org/', 'OpenFreeMap')} · {link('https://mapterhorn.com/attribution', 'Mapterhorn')}</dd>
        <dt>Terrain</dt>
        <dd>{link('https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM', 'Copernicus DEM GLO-90/30')}</dd>
        <dt>Sites</dt>
        <dd>{link('https://www.paragliding.earth/', 'ParaglidingEarth')}</dd>
        <AirspaceCredit />
        <dt>Privacy</dt>
        <dd>No cookies · No ad tracking</dd>
        <dt>Location</dt>
        <dd>
          Saved on device
          {onClearLocation ? <> · <button type="button" class="about-clear" onClick={() => { onClearLocation(); setCleared(true); }}>{cleared ? 'Cleared' : 'Clear location data'}</button></> : null}
        </dd>
        <dt>Visits</dt>
        <dd>{link('https://www.cloudflare.com/web-analytics/', 'Cloudflare Web Analytics')}</dd>
        <dt>Errors</dt>
        <dd>Counts, browser and message</dd>
        <dt>Contact</dt>
        <dd><a href="mailto:contact@windmark.app">contact@windmark.app</a></dd>
      </dl>
      <p class="about-links">
        {reportLink('forecast.yml', 'Report forecast')}
        {reportLink('bug.yml', 'Report bug')}
        {link(REPO, 'Source')}
        {link('/THIRD_PARTY_NOTICES.txt', 'Notices')}
      </p>
    </div>
  );
}
