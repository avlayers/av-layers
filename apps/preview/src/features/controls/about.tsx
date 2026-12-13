import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { formatModelResolutionKm, modelRegionSubtitle } from './topbar-model';
import { AIRSPACE_TAG } from '../airspace/airspace-release';

const REPO = 'https://github.com/avlayers/av-layers';
/** The deployed commit, short; empty in a dev server. */
const revision = (): string => document.querySelector<HTMLMetaElement>('meta[name="build-deployment"]')?.content.slice(0, 7).replace(/^%.*/, '') ?? '';
/** A GitHub issue form with the view on screen filled in, read at the press so it is the view the pilot reports. */
const reportUrl = (template: string): string => `${REPO}/issues/new?${new URLSearchParams({ template, link: location.href })}`;

const link = (href: string, text: string) => <a href={href} target="_blank" rel="noopener">{text}</a>;

/** The About rows inside ⋯: models and their grids, sources, privacy, reports and source code. Loaded on first open. */
export function About() {
  return (
    <div class="about">
      <p class="about-head"><strong>AV Layers</strong> <span class="about-rev">{revision()}</span></p>
      {/* D1: John's decision on a one-line notice; it goes here if he wants one. */}
      <table class="about-models">
        <tbody>
          {MODEL_OPTIONS.map(option => (
            <tr key={option.modelId}>
              <th scope="row">{option.modelId === 'av-wrf' ? 'WRF' : option.label}</th>
              <td>{modelRegionSubtitle(option.modelId)}</td>
              <td>{formatModelResolutionKm(option.modelId)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl class="about-sources">
        <dt>Forecast</dt>
        <dd>{link('https://www.noaa.gov/', 'NOAA')} · {link('https://opendata.dwd.de/', 'DWD')} · {link('https://eccc-msc.github.io/open-data/', 'ECCC')} · {link('https://www2.mmm.ucar.edu/wrf/users/', 'WRF')}</dd>
        <dt>Map</dt>
        <dd>{link('https://www.openstreetmap.org/copyright', 'OpenStreetMap')} · {link('https://openfreemap.org/', 'OpenFreeMap')} · {link('https://mapterhorn.com/attribution', 'Mapterhorn')}</dd>
        <dt>Sites</dt>
        <dd>{link('https://www.paragliding.earth/', 'ParaglidingEarth')}</dd>
        {AIRSPACE_TAG ? <><dt>Airspace</dt><dd>{link('https://www.openaip.net/', 'openAIP')}</dd></> : null}
        <dt>Privacy</dt>
        <dd>No cookies · No tracking</dd>
      </dl>
      <p class="about-links">
        <a href={REPO} target="_blank" rel="noopener" onClick={event => { event.currentTarget.href = reportUrl('forecast.yml'); }}>Report forecast</a>
        <a href={REPO} target="_blank" rel="noopener" onClick={event => { event.currentTarget.href = reportUrl('bug.yml'); }}>Report bug</a>
        {link(REPO, 'Source')}
      </p>
    </div>
  );
}
