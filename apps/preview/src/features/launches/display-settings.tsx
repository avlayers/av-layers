import { baseUnitSystem, resolvedClimbUnit, resolvedWindUnit, type DisplayUnits, type UnitPreferences } from '@av/client';
import type { WindgramTheme } from '@av/windgram';
import { isMixedUnits, toUnitPreferences } from '../../platform/units';
import { AirspaceCredit } from '../airspace/airspace-credit';
import { THEME_PICKER, type MapTheme } from '../../themes/registry';
import { CHART_THEMES } from '../../themes/windgram';
import { Glyph } from '../../ui/glyphs';

const REPO = 'https://github.com/avlayers/av-layers';
const extLink = (href: string, text: string) => <a href={href} target="_blank" rel="noopener noreferrer">{text}</a>;

interface DisplaySettingsPopoverProps {
  readonly theme: MapTheme;
  readonly wgTheme: WindgramTheme;
  readonly units: DisplayUnits;
  readonly onThemeChange: (theme: MapTheme) => void;
  readonly onWgThemeChange: (theme: WindgramTheme) => void;
  readonly onUnitsChange: (units: UnitPreferences) => void;
}

export function DisplaySettingsPopover({
  theme,
  wgTheme,
  units,
  onThemeChange,
  onWgThemeChange,
  onUnitsChange
}: DisplaySettingsPopoverProps) {
  const prefs = toUnitPreferences(units);
  const system = baseUnitSystem(prefs), wind = resolvedWindUnit(prefs), climb = resolvedClimbUnit(prefs);
  const seg = (label: string, aria: string, opts: readonly (readonly [string, boolean, () => void])[], extra?: preact.ComponentChildren) => (
    <div class="launch-display-row">
      <span class="launch-display-label">{label}{extra}</span>
      <div class="launch-seg" role="group" aria-label={aria}>
        {opts.map(([text, on, pick]) => <button key={text} type="button" class="launch-seg-btn" aria-pressed={on ? 'true' : 'false'} onClick={pick}>{text}</button>)}
      </div>
    </div>
  );
  return (
    <details class="launch-pop launch-display-pop pop">
      <summary class="launch-icon-btn" aria-label="Display settings" title="Display settings">
        <Glyph id="ellipsis" width={16} height={16} />
      </summary>
      <div class="launch-display-body pop-body">
        {seg('Units', 'Units', [
          ['km · m', system === 'metric', () => onUnitsChange(toUnitPreferences({ ...prefs, system: 'metric' }))],
          ['mi · ft', system === 'imperial', () => onUnitsChange(toUnitPreferences({ ...prefs, system: 'imperial' }))],
        ], isMixedUnits(prefs) ? <> · <button type="button" class="launch-display-reset" aria-label={`Reset wind and climb to ${system === 'imperial' ? 'mi · ft' : 'km · m'}`} onClick={event => {
          const row = (event.currentTarget as HTMLButtonElement).closest('.launch-display-row');
          onUnitsChange({ system });
          row?.querySelector<HTMLButtonElement>('.launch-seg-btn[aria-pressed="true"]')?.focus();
        }}>Reset</button></> : null)}
        {seg('Wind', 'Wind units', [
          ['km/h', wind === 'km/h', () => onUnitsChange(toUnitPreferences({ ...prefs, wind: 'km/h' }))],
          ['mph', wind === 'mph', () => onUnitsChange(toUnitPreferences({ ...prefs, wind: 'mph' }))],
        ])}
        {seg('Climb', 'Climb units', [
          ['m/s', climb === 'm/s', () => onUnitsChange(toUnitPreferences({ ...prefs, climb: 'm/s' }))],
          ['ft/min', climb === 'ft/min', () => onUnitsChange(toUnitPreferences({ ...prefs, climb: 'ft/min' }))],
        ])}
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
