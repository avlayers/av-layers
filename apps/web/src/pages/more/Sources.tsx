/** The models of this place with their last run, and the data sources of the app. */
import { DAY_MS } from '@av/sky/math';
import { valueOf, type Run } from '@av/feed';
import type { Credit } from '@av/map';
import { Icon } from '@av/ui';
import { momentText } from '../../core/clock.ts';
import { feed } from '../../core/feed.ts';
import { middle } from '../../core/state.ts';
import { mapStage } from '../../map/MapView.tsx';
import { PageHead } from '../../parts/Head.tsx';
import { LinkLine } from '../Line.tsx';

/** The sources of the forecasts, launches and airspace. The map lists its own. */
const SOURCES: readonly Credit[] = [
  {
    name: 'Copernicus DEM',
    what: 'Heights of the forecast, © DLR and Airbus',
    url: 'https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM'
  },
  { name: 'ParaglidingEarth', what: 'Launches, CC BY-SA 3.0', url: 'https://www.paragliding.earth/' },
  { name: 'openAIP', what: 'Airspace, CC BY-NC 4.0', url: 'https://www.openaip.net' },
  { name: 'DWD', what: 'ICON and ICON-EU, CC BY 4.0', url: 'https://opendata.dwd.de/' },
  { name: 'NOAA', what: 'GFS and RRFS', url: 'https://www.noaa.gov/' },
  { name: 'ECCC', what: 'HRDPS', url: 'https://eccc-msc.github.io/open-data/' },
  { name: 'WRF', what: 'Regional models', url: 'https://www2.mmm.ucar.edu/wrf/users/' }
];
const SOURCE_CODE = 'https://github.com/avlayers/av-layers';
function RunLine({ run: { name, gridKm, cycle, end, late } }: { readonly run: Run }) {
  return (
    <div class="line" data-size="tall">
      <b class="grid-km">
        {Math.round(gridKm * 10) / 10}
        <small>km</small>
      </b>
      <b>
        {name}
        <small>
          {momentText(cycle)}
          {late && <Icon id="clock" size="xs" />}
        </small>
      </b>
      <span>{Math.max(1, Math.round((end - cycle) / DAY_MS))} d</span>
    </div>
  );
}
export const Sources = () => (
  <>
    <PageHead />
    <div data-scroll>
      {(valueOf(feed().runs(middle())) ?? []).map(run => (
        <RunLine key={run.model} run={run} />
      ))}
      {[...(mapStage()?.land?.credits ?? []), ...SOURCES].map(({ name, what, url }) => (
        <LinkLine key={name} href={url} icon="link" name={name} small={what} />
      ))}
      <LinkLine href={SOURCE_CODE} icon="link" name="Source code" small="AGPL-3.0" />
      {!feed().invented && <LinkLine href="/THIRD_PARTY_NOTICES.txt" icon="file" name="Licences" />}
    </div>
  </>
);
