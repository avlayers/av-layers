/** The models of this place with their last run, and the data sources of the app. */
import { FORECAST_CREDITS } from '@av/contracts/credits';
import { daysOf, type Run } from '@av/feed';
import type { Credit } from '@av/map';
import { isInvented, momentText, runsAtMiddle } from '@av/state/view';
import { Icon } from '@av/ui';
import { mapStage } from '../../map/stage.ts';
import { photoCredits } from '../../map/photo.ts';
import { PageHead } from '../../parts/Head.tsx';
import { LinkLine } from '../../parts/Line.tsx';
import { paneIcons } from '@av/tokens/pane-icons';

/** The sources of the forecasts, launches and airspace. The map lists its own. */
const SOURCES: readonly Credit[] = [
  {
    name: 'Copernicus DEM',
    what: 'Heights of the forecast, © DLR and Airbus',
    url: 'https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM'
  },
  { name: 'ParaglidingEarth', what: 'Launches, CC BY-SA 3.0', url: 'https://www.paragliding.earth/' },
  { name: 'openAIP', what: 'Airspace, CC BY-NC 4.0', url: 'https://www.openaip.net' },
  ...FORECAST_CREDITS.map(({ name, what, url, licence, licenceUrl, modified }) => ({
    name,
    what: [what, licence, modified && 'modified'].filter(Boolean).join(', '),
    url: licenceUrl ?? url
  }))
];
const SOURCE_CODE = 'https://github.com/avlayers/av-layers';
function RunLine({ run }: { readonly run: Run }) {
  return (
    <div class="line" data-size="tall">
      <b class="grid-km">
        {run.gridKm}
        <small>km</small>
      </b>
      <b>
        {run.name}
        <small>
          {momentText(run.forced)}
          {run.late && <Icon id="clock" size="xs" />}
        </small>
      </b>
      <span>{daysOf(run)} d</span>
    </div>
  );
}
export const Sources = () => (
  <>
    <PageHead />
    <div data-scroll>
      {runsAtMiddle().map(run => (
        <RunLine key={run.model} run={run} />
      ))}
      {[...(mapStage()?.land?.credits ?? []), ...SOURCES].map(({ name, what, url }) => (
        <LinkLine key={name} href={url} icon={paneIcons.link} name={name} small={what} />
      ))}
      {photoCredits().map(({ name, url }) =>
        url ? (
          <LinkLine key={name} href={url} icon={paneIcons.link} name={name} small="Imagery" />
        ) : (
          <div key={name} class="line">
            <Icon id={paneIcons.sat} size="lg" />
            <b>
              {name}
              <small>Imagery</small>
            </b>
            <span />
          </div>
        )
      )}
      <LinkLine href={SOURCE_CODE} icon={paneIcons.link} name="Source code" small="AGPL-3.0" />
      {!isInvented() && <LinkLine href="/v2/THIRD_PARTY_NOTICES.txt" icon="file" name="Licences" />}
    </div>
  </>
);
