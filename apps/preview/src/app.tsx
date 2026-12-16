import type { PreviewCommands } from './app/preview-commands';
import type { PreviewStore } from './stores/app-store';
import { BottomDock } from './features/controls/bottom-dock';
import { FieldRow } from './features/controls/field-row';
import { ModelPicker } from './features/controls/model-picker';
import { RightRail } from './features/controls/right-rail';
import { Toasts } from './features/controls/toasts';
import { PointCard } from './features/point/point-card';
import { PointPanel } from './features/point/point-panel';

/** The run's freshness for screen readers; its own component, so a notices change re-renders only this line. */
export function Freshness({ store }: { store: PreviewStore }) {
  return <p id="freshness" class="sr-only">{store.view.notices.value.freshness}</p>;
}

/** The page layout: each view reads its own slice of `store` and calls `commands`. */
export function App({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  return (
    <>
      <button type="button" id="forecast-here" class="sr-only-focusable" aria-keyshortcuts="F" onClick={() => commands.forecastAtCenter()}>Forecast at map centre</button>
      <div id="map" class="map" />
      <header id="topbar" class="topbar">
        <div class="topbar-row">
          <ModelPicker store={store} commands={commands} />
          <FieldRow store={store} commands={commands} />
        </div>
      </header>
      <RightRail store={store} commands={commands} />
      <BottomDock store={store} commands={commands} />
      <Toasts store={store} commands={commands} />
      <Freshness store={store} />
      <div id="route-host" />
      <div id="packs-host" />
      <PointCard store={store} commands={commands} />
      <PointPanel store={store} commands={commands} />
    </>
  );
}
