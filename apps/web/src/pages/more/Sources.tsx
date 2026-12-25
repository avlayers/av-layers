/** The models of this place with their last run, and the data sources of the app. */
import { valueOf, type Run } from '@av/feed';
import { Icon } from '@av/ui';
import { clockNow } from '../../core/clock.ts';
import { feed } from '../../core/feed.ts';
import { format } from '../../core/format.ts';
import { middle } from '../../core/state.ts';
import { hourOf } from '../../core/time.ts';
import { PageHead } from '../../parts/Head.tsx';
import { LinkLine } from '../Line.tsx';

const SOURCES: readonly { readonly name: string; readonly what: string; readonly href: string }[] = [
  {
    name: 'OpenStreetMap',
    what: 'Map, © contributors, tiles by OpenFreeMap',
    href: 'https://www.openstreetmap.org/copyright'
  },
  { name: 'Mapterhorn', what: 'Heights of the map', href: 'https://mapterhorn.com/attribution' },
  {
    name: 'Copernicus DEM',
    what: 'Heights of the forecast, © DLR and Airbus',
    href: 'https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM'
  },
  { name: 'ParaglidingEarth', what: 'Launches, CC BY-SA 3.0', href: 'https://www.paragliding.earth/' },
  { name: 'openAIP', what: 'Airspace, CC BY-NC 4.0', href: 'https://www.openaip.net' },
  { name: 'DWD', what: 'ICON and ICON-EU, CC BY 4.0', href: 'https://opendata.dwd.de/' },
  { name: 'NOAA', what: 'GFS and RRFS', href: 'https://www.noaa.gov/' },
  { name: 'ECCC', what: 'HRDPS', href: 'https://eccc-msc.github.io/open-data/' },
  { name: 'WRF', what: 'Regional models', href: 'https://www2.mmm.ucar.edu/wrf/users/' }
];
const SOURCE_CODE = 'https://github.com/avlayers/av-layers';
const DAY_MS = 86_400_000;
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
          {format().clock(hourOf(clockNow().t(cycle)))}
          {late && <Icon id="clock" size="xs" />}
        </small>
      </b>
      <span>{Math.max(1, Math.round((end - cycle) / DAY_MS))} d</span>
    </div>
  );
}
export const Sources = () => (
  <>
    <PageHead title="" />
    <div data-scroll>
      {(valueOf(feed().runs(middle())) ?? []).map(run => (
        <RunLine key={run.model} run={run} />
      ))}
      {SOURCES.map(({ name, what, href }) => (
        <LinkLine key={name} href={href} icon="link" name={name} small={what} />
      ))}
      <LinkLine href={SOURCE_CODE} icon="link" name="Source code" small="AGPL-3.0" />
      {!feed().invented && <LinkLine href="/THIRD_PARTY_NOTICES.txt" icon="file" name="Licences" />}
    </div>
  </>
);
