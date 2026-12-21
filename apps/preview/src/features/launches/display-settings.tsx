import { climbUnits, withClimbUnits, baseUnits } from '@av/contracts/units';
import type { UnitSystem } from '@av/client';
import type { WindgramTheme } from '@av/windgram';
import { AirspaceCredit } from '../airspace/airspace-credit';
import { THEME_PICKER, type MapTheme } from '../../themes/registry';
import { CHART_THEMES } from '../../themes/windgram';
import { Glyph } from '../../ui/glyphs';

const REPO = 'https://github.com/avlayers/av-layers';
const extLink = (href: string, text: string) => <a href={href} target="_blank" rel="noopener noreferrer">{text}</a>;

interface DisplaySettingsPopoverProps {
  readonly theme: MapTheme;
  readonly wgTheme: WindgramTheme;
  readonly units: UnitSystem;
  readonly onThemeChange: (theme: MapTheme) => void;
  readonly onWgThemeChange: (theme: WindgramTheme) => void;
  readonly onUnitsChange: (units: UnitSystem) => void;
}

export function DisplaySettingsPopover({
  theme,
  wgTheme,
  units,
  onThemeChange,
  onWgThemeChange,
  onUnitsChange
}: DisplaySettingsPopoverProps) {
  return (
    <details class="launch-pop launch-display-pop pop">
      <summary class="launch-icon-btn" aria-label="Display settings" title="Display settings">
        <Glyph id="ellipsis" width={16} height={16} />
      </summary>
      <div class="launch-display-body pop-body">
        <div class="launch-display-row">
          <span class="launch-display-label">Units</span>
          <div class="launch-seg" role="group" aria-label="Units">
            <button type="button" class="launch-seg-btn" aria-pressed={baseUnits(units) === 'metric' ? 'true' : 'false'} onClick={() => onUnitsChange('metric')}>km</button>
            <button type="button" class="launch-seg-btn" aria-pressed={baseUnits(units) === 'imperial' ? 'true' : 'false'} onClick={() => onUnitsChange('imperial')}>mi</button>
          </div>
        </div>
        <div class="launch-display-row">
          <span class="launch-display-label">Climb</span>
          <div class="launch-seg" role="group" aria-label="Climb">
            <button type="button" class="launch-seg-btn" aria-pressed={climbUnits(units) === 'metric' ? 'true' : 'false'} onClick={() => onUnitsChange(withClimbUnits(units, 'metric'))}>m/s</button>
            <button type="button" class="launch-seg-btn" aria-pressed={climbUnits(units) === 'imperial' ? 'true' : 'false'} onClick={() => onUnitsChange(withClimbUnits(units, 'imperial'))}>ft/min</button>
          </div>
        </div>
        <label class="launch-display-row">
          <span class="launch-display-label">Theme</span>
          <select class="launches-select" aria-label="Theme" value={theme} onChange={event => onThemeChange((event.currentTarget as HTMLSelectElement).value as MapTheme)}>
            {THEME_PICKER.map(opt => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
          </select>
        </label>
        <label class="launch-display-row">
          <span class="launch-display-label">Charts</span>
          <select class="launches-select" aria-label="Chart style" value={wgTheme} onChange={event => onWgThemeChange((event.currentTarget as HTMLSelectElement).value as WindgramTheme)}>
            {CHART_THEMES.map(opt => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
          </select>
        </label>
        <div class="launch-display-credits">
          <dl class="launch-display-sources">
            <dt>Forecast</dt>
            <dd>{extLink('https://www.noaa.gov/', 'NOAA')} · {extLink('https://opendata.dwd.de/', 'DWD')} ({extLink('https://creativecommons.org/licenses/by/4.0/', 'CC BY 4.0')}, modified) · {extLink('https://eccc-msc.github.io/open-data/', 'ECCC')} · {extLink('https://www2.mmm.ucar.edu/wrf/users/', 'WRF')}</dd>
            <dt>Terrain</dt>
            <dd>{extLink('https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM', 'Copernicus DEM GLO-90/30')}</dd>
            <dt>Sites</dt>
            <dd>{extLink('https://www.paragliding.earth/', 'ParaglidingEarth')} (CC BY-SA 3.0) · {extLink('https://www.openstreetmap.org/copyright', '© OpenStreetMap contributors')}</dd>
            <AirspaceCredit />
          </dl>
          <p class="launch-display-links">
            {extLink(REPO, 'Source')}
            {extLink('/THIRD_PARTY_NOTICES.txt', 'Notices')}
          </p>
        </div>
      </div>
    </details>
  );
}
