import { FORECAST_DISCLAIMER } from '@av/contracts/safety';
import { AUTO_MODEL_ID, formatZoneTime } from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import type { ModelId } from '@av/contracts/publication';
import type { ComponentChildren } from 'preact';
import type { PreviewCommands } from './app/preview-commands';
import type { PreviewStore } from './stores/app-store';
import { BottomDock } from './features/controls/bottom-dock';
import { drawable } from './features/forecast/forecast-model';
import { convergenceLinesTraceable } from './features/lift-map/convergence-lines-channel';
import { convergenceLinesNote } from './features/controls/legend-model';
import { fieldName } from './layers/channels';
import { ModelEmblem } from './features/controls/topbar-icons';
import { FieldRow, PeekButton, WindChip } from './features/controls/field-row';
import { REFERENCE_OFF, rowField } from './features/controls/field-overlays';
import { SiteSearch } from './features/sites/site-search-box';
import { cardHour, CloseGlyph, PointCard } from './features/point/point-card';
import { ShortcutHelp } from './features/controls/shortcut-help';
import { routeOpen } from './app/route-wiring';
import { formatWind } from './features/sites/site-search';
import { cleanModelDisplayLabel, formatModelResolutionKm, modelRegionSubtitle } from './features/controls/topbar-model';

const TOAST_GLYPHS = {
  info: <><circle cx="8" cy="8" r="6.5" /><path d="M8 7.2v3.6M8 5h.01" /></>,
  warn: <path d="M8 1.8 15 14H1zM8 6.5v3.2M8 11.8h.01" />,
  error: <><circle cx="8" cy="8" r="6.5" /><path d="m5.6 5.6 4.8 4.8m0-4.8-4.8 4.8" /></>,
  busy: <path d="M8 1.5a6.5 6.5 0 1 0 6.5 6.5" />
} as const;

/** One notice: hidden while `text` is empty; children replace the text when it needs a button. */
function Toast({ id, kind, text, title, children }: { id?: string; kind: keyof typeof TOAST_GLYPHS; text?: string; title?: string; children?: ComponentChildren }) {
  const error = kind === 'error';
  return (
    <p id={id} class={`toast is-${kind}`} role={error ? 'alert' : 'status'} hidden={text !== undefined && !text} title={title || undefined}>
      <svg class="toast-glyph" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{TOAST_GLYPHS[kind]}</svg>
      <span class="toast-text">{children ?? text}</span>
    </p>
  );
}

interface AppProps {
  readonly store: PreviewStore;
  readonly commands: PreviewCommands;
  readonly offline: boolean;
  readonly fixtureModel: ModelId;
}

export function App({ store, commands, offline, fixtureModel }: AppProps) {
  const intent = store.view.intent.value;
  const forecast = store.view.forecast.value;
  const overlay = store.view.overlay.value;
  const point = store.view.point.value;
  const wind = store.view.wind.value;
  const location = store.view.location.value;
  const notices = store.view.notices.value;

  const frames = forecast.build ? renderedFrames(forecast.build.manifest).flatMap(frame => frame.id ? [{ id: frame.id, validTime: frame.validTime }] : []) : [];
  const build = forecast.build;
  const activeBuild = build && !forecast.expired ? build : null;
  const convergenceSupported = !!build && drawable(build, 'bl-convergence');

  const isAutoModel = !offline && intent.model === AUTO_MODEL_ID;
  const effectiveModelId = isAutoModel ? (activeBuild?.manifest.model ?? null) : intent.model;
  const resolvedOption = effectiveModelId ? MODEL_OPTIONS.find(option => option.modelId === effectiveModelId) : undefined;
  const rawLabel = isAutoModel
    ? (activeBuild ? `Auto · ${resolvedOption ? cleanModelDisplayLabel(resolvedOption.label) : activeBuild.manifest.model}` : 'Auto')
    : (resolvedOption ? cleanModelDisplayLabel(resolvedOption.label) : intent.model);
  const name = offline ? 'Synthetic fixture' : rawLabel;
  const activeModelKm = offline ? null : formatModelResolutionKm(effectiveModelId);
  const buildModelLabel = offline ? 'This fixture' : build ? (MODEL_OPTIONS.find(option => option.modelId === build.manifest.model) ? cleanModelDisplayLabel(MODEL_OPTIONS.find(option => option.modelId === build.manifest.model)!.label) : build.manifest.model) : '';
  const buildKm = build && !offline ? formatModelResolutionKm(build.manifest.model) : null;
  // Lines need a fine grid: on a coarse one they stay on and say why nothing draws here.
  const linesBlocked = convergenceSupported && !convergenceLinesTraceable(build) ? `${buildModelLabel} grid${buildKm ? ` (${buildKm})` : ''} too coarse here` : undefined;
  // The pilot's Field where this build lacks it: it stays chosen, and the row and legend say what draws instead.
  const chosenField = intent.requestedLayer ?? 'lift';
  const missingField = build && intent.requestedLayer && rowField(intent.requestedLayer) !== rowField(intent.customLayer) ? intent.requestedLayer : null;
  const fieldNote = missingField ? `Not in ${buildModelLabel}; showing ${fieldName(intent.customLayer ?? 'lift')}` : '';
  const displayed = overlay.displayed;
  const legendBuild = displayed?.build ?? null;
  const linesOver = intent.convergenceLinesVisible && !intent.peeking && displayed?.layer !== 'bl-convergence';
  const linesNote = !linesOver || !legendBuild ? null
    : !convergenceSupported ? 'None on this model'
    : linesBlocked ?? convergenceLinesNote(legendBuild, intent.units);
  const emblem = offline ? fixtureModel : (isAutoModel ? (activeBuild?.manifest.model ?? 'auto') : intent.model);

  const modelChoices: ReadonlyArray<{
    readonly modelId: ModelId;
    readonly label: string;
    readonly subtitle?: string;
    readonly kmBadge: string | null;
    readonly isAuto?: boolean;
  }> = offline
    ? [{ modelId: fixtureModel, label: 'Synthetic fixture', kmBadge: null }]
    : [
        {
          modelId: AUTO_MODEL_ID as ModelId,
          label: 'Auto',
          subtitle: 'Finest grid',
          kmBadge: isAutoModel && activeModelKm ? activeModelKm : 'Finest',
          isAuto: true
        },
        ...MODEL_OPTIONS.map(option => ({
          modelId: option.modelId,
          label: cleanModelDisplayLabel(option.label),
          subtitle: modelRegionSubtitle(option.modelId),
          kmBadge: formatModelResolutionKm(option.modelId)
        }))
      ];

  const selectedIndex = Math.max(0, frames.findIndex(frame => frame.id === forecast.selectedFrame));
  const selected = frames.find(frame => frame.id === forecast.selectedFrame);
  const timestamp = !build || !selected ? (forecast.expired ? 'Build expired — overlay removed' : 'No frame selected')
    : `Selected · ${formatZoneTime(Date.parse(selected.validTime), forecast.timeZone, 'stamp')}`;
  const controlsDisabled = !build || forecast.expired || forecast.mapFailed || forecast.pendingModel !== null;

  return (
    <>
      <button type="button" id="forecast-here" class="sr-only-focusable" aria-keyshortcuts="F" onClick={() => commands.forecastAtCenter()}>Forecast at map center</button>
      <div id="map" />
      <header id="topbar">
        <div class="topbar-row">
          <details id="model-picker">
            <summary
              id="model-selected"
              data-model={emblem}
              data-auto={isAutoModel ? 'true' : 'false'}
              title={activeModelKm ? `${name} · ${activeModelKm}` : name}
            >
              {isAutoModel ? <ModelEmblem isAuto /> : null}
              <span class="model-copy">
                <span id="model-name">{name}</span>
                {notices.runAge ? <span id="model-run">{notices.runAge}</span> : null}
              </span>
              {activeModelKm ? <span class="model-res-badge" aria-label={`Approximate resolution ${activeModelKm}`}>{activeModelKm}</span> : null}
              <span class="model-caret" aria-hidden="true">▾</span>
            </summary>
            <div id="models" role="toolbar" aria-label="Forecast model">
              {modelChoices.map(choice => {
                const isSelected = offline || choice.modelId === intent.model;
                return (
                  <button
                    key={choice.modelId}
                    type="button"
                    class={isSelected ? 'model-button is-selected' : 'model-button'}
                    value={choice.modelId}
                    disabled={forecast.mapFailed || forecast.pendingModel !== null}
                    onClick={event => {
                      const details = (event.currentTarget as HTMLElement).closest('details');
                      if (details) details.open = false;
                      commands.selectModel(choice.modelId);
                    }}
                  >
                    <span class="model-choice-lead">
                      <ModelEmblem isAuto={Boolean(choice.isAuto)} />
                      <span class="model-choice-copy">
                        <span class="model-choice-title">{choice.label}</span>
                        {choice.subtitle ? <span class="model-choice-sub">{choice.subtitle}</span> : null}
                      </span>
                    </span>
                    {choice.kmBadge ? <span class="model-choice-km">{choice.kmBadge}</span> : null}
                  </button>
                );
              })}
              <p class="model-disclaimer">{FORECAST_DISCLAIMER}</p>
            </div>
          </details>

          <FieldRow
            build={build}
            options={forecast.layers}
            selected={chosenField}
            elsewhere={fieldNote}
            theme={intent.theme}
            units={intent.units}
            reference={intent.reference}
            disabled={controlsDisabled}
            windSupported={wind.supported}
            convergenceSupported={convergenceSupported}
            linesBlocked={linesBlocked}
            windVisible={intent.windVisible}
            windStyle={intent.windStyle}
            windPaused={intent.windPaused}
            cloudsVisible={intent.cloudsVisible}
            rainVisible={intent.rainVisible}
            isobarsVisible={intent.isobarsVisible}
            convergenceLinesVisible={intent.convergenceLinesVisible}
            ascentOnly={intent.ascentOnly}
            peeking={intent.peeking}
            channelStatus={{ ...notices.skyStatus, wind: wind.status }}
            onPrepare={commands.prepareLayer}
            onSelect={commands.selectLayer}
            onHint={commands.hint}
            onToggle={commands.toggleWeatherLayer}
            onPrepareChannel={commands.prepareWeatherChannel}
            onAscentOnly={commands.setAscentOnly}
            onWindStyle={style => commands.setWind({ style, visible: true, paused: intent.windPaused, height: intent.windHeight })}
            onWindPaused={paused => commands.setWind({ style: intent.windStyle, visible: true, paused, height: intent.windHeight })}
            onTheme={commands.setTheme}
            onUnits={commands.setUnits}
          />
        </div>
      </header>
      <aside id="right-rail" aria-label="Map instruments">
        {offline ? null : <SiteSearch units={intent.units} disabled={forecast.mapFailed} onPrepare={commands.prepareSiteSearch} onFind={commands.findSites} onLocate={commands.locateForSearch} onOpen={commands.openSite} />}
        <button
          id="locate" type="button" aria-label="Go to current location"
          aria-busy={location.busy} disabled={location.busy || forecast.mapFailed} onClick={commands.locate}
        >
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <circle cx="12" cy="12" r="6.8" /><circle cx="12" cy="12" r="2.2" /><path d="M12 2v3.5m0 13V22M2 12h3.5m13 0H22" />
          </svg>
        </button>
        <PeekButton peeking={intent.peeking} disabled={controlsDisabled} onPeek={commands.setPeeking} />
        <WindChip height={intent.windHeight} units={intent.units} active={intent.windVisible && !intent.peeking} supported={wind.supported} onHint={commands.hint} />
        <button
          id="route-button" type="button" class={`rail-button${routeOpen.value ? ' is-on' : ''}`} aria-pressed={routeOpen.value}
          aria-label="Route planner" title="Plan a route (X)" aria-keyshortcuts="X" disabled={forecast.mapFailed} onClick={commands.toggleRoute}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="5" cy="18" r="2.2" /><circle cx="19" cy="6" r="2.2" /><path d="M7 16.5 11 12l3 2.5 3.6-6.6" />
          </svg>
        </button>
        <ShortcutHelp />
      </aside>
      <BottomDock
        build={displayed?.build ?? null}
        layer={displayed?.layer ?? null}
        theme={intent.theme}
        liftVisible={intent.liftVisible}
        cloudsVisible={intent.cloudsVisible}
        rainVisible={intent.rainVisible}
        isobarsVisible={intent.isobarsVisible}
        linesNote={linesNote}
        onShowConvergence={linesBlocked ? () => commands.selectLayer('bl-convergence') : undefined}
        fieldNote={fieldNote}
        ascentOnly={intent.ascentOnly}
        units={intent.units}
        reference={intent.reference}
        referenceOff={intent.customLayer !== null ? REFERENCE_OFF : null}
        onHint={commands.hint}
        disabled={controlsDisabled}
        opacity={intent.opacity}
        scaleWidth={notices.scaleWidth}
        scaleText={notices.scaleText}
        frameStatus={notices.frameStatus}
        quality={overlay.quality ?? 'none'}
        windActive={intent.windVisible && wind.supported}
        overviewReady={notices.overviewReady}
        overviewTotal={notices.overviewTotal}
        detailReady={notices.detailReady}
        preparationLimited={notices.preparationLimited}
        selectedIndex={selectedIndex}
        frameCount={frames.length}
        timestamp={timestamp}
        onReference={commands.selectReference}
        onPrepareLayer={commands.prepareLayer}
        onOpacity={commands.setOpacity}
        onOpacityStart={commands.beginOpacityGesture}
        onOpacityReset={commands.resetOpacityGesture}
        onAscentOnly={commands.setAscentOnly}
      />
      <div id="toasts">
        {offline ? <Toast kind="warn">SYNTHETIC FIXTURE — development data</Toast> : null}
        <Toast id="horizon-notice" kind="info" text={notices.horizon} />
        <Toast id="shortcut-hint" kind="info" text={notices.hint} />
        <Toast id="location-status" kind={location.busy ? 'busy' : 'info'} text={location.message} title={location.detail} />
        <Toast id="new-run" kind="info" text={notices.newRun}>
          {notices.newRun} <button type="button" onClick={() => commands.updateRun()}>Update</button>
        </Toast>
        <Toast id="tile-error" kind="error" text={notices.tileError} />
        <Toast id="error" kind="error" text={notices.error} />
      </div>
      <p id="freshness" class="sr-only">{notices.freshness}</p>
      <div id="route-host" />
      <PointCard
        open={point.open && !point.expanded}
        place={point.site ? point.location : ''}
        sectors={point.site?.wind}
        elevationM={point.elevationM ?? null}
        hour={point.validMs == null ? '' : cardHour(point.validMs, forecast.timeZone)}
        values={point.card ?? null}
        failed={point.failed ?? false}
        units={intent.units}
        reference={intent.reference}
        actionsOff={forecast.expired ? 'This run has expired' : forecast.pendingModel !== null ? 'Loading the model' : null}
        onClose={commands.closePoint}
        onAction={commands.pointAction}
        onCopy={commands.copyPointCoords}
      />
      <section
        id="point-card"
        aria-label="Point forecast"
        hidden={!point.open}
        data-collapsed={point.expanded ? undefined : 'true'}
        aria-hidden={point.expanded ? undefined : 'true'}
        inert={!point.expanded}
        aria-busy={point.busy}
      >
        <button type="button" id="point-card-close" class="point-close" aria-label="Close point forecast" onClick={commands.closePoint}>
          <CloseGlyph />
        </button>
        <div id="point-body" tabindex={-1} />
        <p id="point-status" role="status" hidden={!point.status}>{point.status}</p>
        <details
          id="point-settings"
          class="point-info-tip"
          onToggle={event => {
            const target = event.currentTarget as HTMLDetailsElement;
            if (!target.open) return;
            const keyPop = target.closest('#point-card')?.querySelector<HTMLDetailsElement>('.av-windgram-key-pop[open]');
            if (keyPop) keyPop.open = false;
          }}
        >
          <summary id="point-info-trigger" aria-label="Point details" title={(point.detailLocation ?? point.location) || 'Point details'}>
            <span class="point-info-coords">{point.location}</span>
            <span class="point-info-glyph" aria-hidden="true">ⓘ</span>
          </summary>
          <div class="point-settings-body">
            <p id="point-location">{point.detailLocation ?? point.location}</p>
            <p id="point-wind" role="status" hidden={!point.wind}>{point.wind}</p>
            {point.site ? (
              <p id="point-site">
                {point.site.wind ? <span>{formatWind(point.site.wind, point.site.windEstimated)}</span> : null}
                {point.site.ref ? <a href={`https://www.paraglidingearth.com/?site=${point.site.ref}`} target="_blank" rel="noopener noreferrer">ParaglidingEarth</a> : null}
                <button id="point-favorite" type="button" onClick={commands.toggleFavoriteSite}>{point.site.favorite ? '★ Saved' : '☆ Save launch'}</button>
              </p>
            ) : null}
            <details id="point-build-details" onToggle={event => { if ((event.currentTarget as HTMLDetailsElement).open) commands.refreshPointDiagnostics(); }}>
              <summary>Build details</summary>
              <dl id="meta" />
            </details>
          </div>
        </details>
      </section>
    </>
  );
}
