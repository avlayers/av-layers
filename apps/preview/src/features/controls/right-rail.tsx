import type { PreviewCommands } from '../../app/preview-commands';
import { packsFailed, packsHeld, packsOpen, packsProgress } from '../../app/pack-wiring';
import { routeOpen } from '../../app/route-wiring';
import { fixture } from '../../app/services';
import type { PreviewStore } from '../../stores/app-store';
import { Glyph } from '../../ui/glyphs';
import { packsSupported } from '../packs/pack-flag';
import { controlsDisabled } from '../forecast/forecast-model';
import { SiteSearch } from '../sites/site-search-box';
import { PeekButton, WindChip } from './field-row';
import { ShortcutHelp } from './shortcut-help';

/** The right column: launch search, locate, peek, wind height, route, downloads and the `?` list. */
export function RightRail({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, wind = store.view.wind.value, location = store.view.location.value;
  return (
    <aside id="right-rail" class="right-rail" aria-label="Map instruments">
      {fixture ? null : <SiteSearch units={intent.units} disabled={forecast.mapFailed} onPrepare={commands.prepareSiteSearch} onFind={commands.findSites} onMarks={commands.searchMarks} onLocate={commands.locateForSearch} onOpen={commands.openSite} />}
      <button class="locate rail-button glass" type="button" aria-label="Go to current location"
        aria-busy={location.busy} disabled={location.busy || forecast.mapFailed} onClick={commands.locate}
      >
        <Glyph id="locate" width={19} height={19} />
      </button>
      <PeekButton peeking={intent.peeking} disabled={controlsDisabled(forecast)} onPeek={commands.setPeeking} />
      <WindChip height={intent.windHeight} units={intent.units} active={intent.windVisible && !intent.peeking} supported={wind.supported} onHint={commands.hint} />
      <button
        id="route-button" type="button" class="rail-button route-button glass" aria-pressed={routeOpen.value}
        aria-label="Route planner" title="Plan a route (X)" aria-keyshortcuts="X" disabled={forecast.mapFailed} onClick={commands.toggleRoute}
      >
        <Glyph id="route-planner" width={20} height={20} />
      </button>
      {packsSupported() ? (
        <button
          id="packs-button" type="button" class="rail-button packs-button glass" aria-pressed={packsOpen.value} aria-label="Download for offline"
          data-progress={packsProgress.value === null ? undefined : ''} data-tone={packsFailed.value ? 'warn' : undefined} data-held={packsHeld.value && packsProgress.value === null ? '' : undefined} style={packsProgress.value === null ? undefined : { '--progress': packsProgress.value }}
          onClick={commands.togglePacks}
        >
          <Glyph id="offline" width={20} height={20} />
          {packsProgress.value === null && (packsFailed.value || packsHeld.value)
            ? <span class="packs-badge" data-tone={packsFailed.value ? 'warn' : undefined}><Glyph id={packsFailed.value ? 'retry' : 'check'} width={10} height={10} /></span> : null}
        </button>
      ) : null}
      <ShortcutHelp />
    </aside>
  );
}
