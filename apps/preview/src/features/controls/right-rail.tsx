import type { PreviewCommands } from '../../app/preview-commands';
import { routeOpen } from '../../app/route-wiring';
import { fixture } from '../../app/services';
import type { PreviewStore } from '../../stores/app-store';
import { Glyph } from '../../ui/glyphs';
import { controlsDisabled } from '../forecast/forecast-model';
import { SiteSearch } from '../sites/site-search-box';
import { PeekButton, WindChip } from './field-row';
import { ShortcutHelp } from './shortcut-help';

/** The right column: the north compass beside its top, launch search, locate, peek, route, desktop zoom, the `?` list, and wind height last, so its slider drops over the open map. */
export function RightRail({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, wind = store.view.wind.value, location = store.view.location.value;
  return (
    <aside id="right-rail" class="right-rail" aria-label="Map instruments">
      <button id="north-compass" class="north-compass glass" type="button" aria-label="Reset to north up" title="North up">
        <Glyph id="compass" width={22} height={22} />
      </button>
      {fixture ? null : <SiteSearch units={intent.units} disabled={forecast.mapFailed} onPrepare={commands.prepareSiteSearch} onFind={commands.findSites} onMarks={commands.searchMarks} onLocate={commands.locateForSearch} onOpen={commands.openSite} />}
      <button class="locate rail-button glass" type="button" aria-label="Go to current location"
        aria-busy={location.busy} disabled={location.busy || forecast.mapFailed} onClick={commands.locate}
      >
        <Glyph id="locate" width={19} height={19} />
      </button>
      <PeekButton peeking={intent.peeking} disabled={controlsDisabled(forecast)} onPeek={commands.setPeeking} />
      <button
        id="route-button" type="button" class="rail-button route-button glass" aria-pressed={routeOpen.value}
        aria-label="Route planner" title="Plan a route (X)" aria-keyshortcuts="X" disabled={forecast.mapFailed} onClick={commands.toggleRoute}
      >
        <Glyph id="route-planner" width={20} height={20} />
      </button>
      <div class="map-zoom glass" role="group" aria-label="Map zoom">
        <button class="map-zoom-btn" type="button" aria-label="Zoom in" title="Zoom in (+)" aria-keyshortcuts="+ ="
          disabled={forecast.mapFailed || forecast.atMaxZoom} onClick={commands.zoomIn}
        >
          <Glyph id="plus" width={18} height={18} />
        </button>
        <button class="map-zoom-btn" type="button" aria-label="Zoom out" title="Zoom out (−)" aria-keyshortcuts="-"
          disabled={forecast.mapFailed || forecast.atMinZoom} onClick={commands.zoomOut}
        >
          <Glyph id="minus" width={18} height={18} />
        </button>
      </div>
      <ShortcutHelp />
      <WindChip height={intent.windHeight} units={intent.units} active={intent.windVisible && !intent.peeking} supported={wind.supported} onHint={commands.hint} />
    </aside>
  );
}
