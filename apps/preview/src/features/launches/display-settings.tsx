import type { UnitSystem } from '@av/client';
import type { WindgramTheme } from '@av/windgram';
import { THEME_OPTIONS, type MapTheme } from '../../themes/registry';
import { CHART_THEMES } from '../../themes/windgram';
import { Glyph } from '../../ui/glyphs';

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
            <button type="button" class="launch-seg-btn" aria-pressed={units === 'metric' ? 'true' : 'false'} onClick={() => onUnitsChange('metric')}>km</button>
            <button type="button" class="launch-seg-btn" aria-pressed={units === 'imperial' ? 'true' : 'false'} onClick={() => onUnitsChange('imperial')}>mi</button>
          </div>
        </div>
        <label class="launch-display-row">
          <span class="launch-display-label">Theme</span>
          <select class="launches-select" aria-label="Theme" value={theme} onChange={event => onThemeChange((event.currentTarget as HTMLSelectElement).value as MapTheme)}>
            {THEME_OPTIONS.map(opt => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
          </select>
        </label>
        <label class="launch-display-row">
          <span class="launch-display-label">Charts</span>
          <select class="launches-select" aria-label="Chart style" value={wgTheme} onChange={event => onWgThemeChange((event.currentTarget as HTMLSelectElement).value as WindgramTheme)}>
            {CHART_THEMES.map(opt => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
          </select>
        </label>
      </div>
    </details>
  );
}
