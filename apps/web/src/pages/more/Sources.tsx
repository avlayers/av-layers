/** Forecasts and sources: which models speak here, how fresh they are, and whose data the app stands on. */
import { valueOf, type Run } from '@av/feed';
import { Icon } from '@av/ui';
import { hourOf } from '../../core/time.ts';
import { clockNow, feed, middle, U } from '../../core/world.ts';
import { PageHead } from '../../parts/Head.tsx';
import { LinkLine } from '../Line.tsx';

const SOURCES: readonly { readonly name: string; readonly what: string; readonly href: string }[] = [
  {
    name: 'OpenStreetMap',
    what: 'Map, © contributors, tiles by OpenFreeMap',
    href: 'https://www.openstreetmap.org/copyright'
  },
  { name: 'Mapterhorn', what: 'Heights', href: 'https://mapterhorn.com/attribution' },
  { name: 'ParaglidingEarth', what: 'Launches, CC BY-SA 3.0', href: 'https://www.paraglidingearth.com' },
  { name: 'OpenAIP', what: 'Airspace, CC BY-NC 4.0', href: 'https://www.openaip.net' },
  { name: 'DWD', what: 'ICON and ICON-EU', href: 'https://www.dwd.de' },
  { name: 'NOAA', what: 'GFS, HRRR, RAP, NAM, RRFS', href: 'https://www.noaa.gov' },
  { name: 'ECCC', what: 'HRDPS', href: 'https://weather.gc.ca' },
  { name: 'Stations', what: 'Measured wind', href: 'https://www.windmark.app' }
];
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
          {U().clock(hourOf(clockNow().t(cycle)))}
          {late && <Icon id="clock" size={15} weight={2.6} />}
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
      {!feed().invented && <LinkLine href="/THIRD_PARTY_NOTICES.txt" icon="file" name="Licences" />}
    </div>
  </>
);
