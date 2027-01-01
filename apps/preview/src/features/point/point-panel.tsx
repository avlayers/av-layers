import { launchPack, packStates } from '../../app/pack-wiring';
import type { PreviewCommands } from '../../app/preview-commands';
import type { PreviewView } from '../../stores/app-store';
import { Glyph } from '../../ui/glyphs';
import { modelRunLabel } from '../controls/topbar-model';
import { formatWind } from '../sites/site-search';
import { pointLaunchHref, SaveStar } from './point-card';
import { Ceiling, modelGround } from './point-widgets';

/** The open point's Windgram host (`#point-body`), its status and its details popover. */
export function PointPanel({ view, commands }: {
  readonly view: Pick<PreviewView, 'point' | 'forecast' | 'intent'>;
  readonly commands: Pick<PreviewCommands,
    'collapsePoint' | 'closePoint' | 'shareView' | 'togglePointFull' |
    'toggleSaved' | 'retryPacks' | 'selectReference' | 'refreshPointDiagnostics'>;
}) {
  const point = view.point.value;
  const forecast = view.forecast.value;
  const intent = view.intent.value;
  const launchHref = pointLaunchHref(point, forecast, intent);
  const modelRun = point.full ? modelRunLabel(point.seriesBuild ?? (forecast.expired ? null : forecast.build)) : null;
  return (
    <section
      id="point-card"
      class="point-card glass"
      aria-label="Point forecast"
      hidden={!point.open}
      data-collapsed={point.expanded ? undefined : ''}
      data-wg-fit={point.full ? '' : undefined}
      aria-hidden={point.expanded ? undefined : 'true'}
      inert={!point.expanded}
      aria-busy={point.busy}
    >
      <div class="point-head-drag" aria-hidden="true" onClick={commands.collapsePoint} />
      <button type="button" id="point-card-back" class="point-card-back point-close"
        aria-label="Back to point card" title="Back to point card" onClick={commands.collapsePoint}>
        <Glyph id="back" width={14} height={14} />
      </button>
      <SaveStar id="point-card-save" className="point-card-save" saved={point.saved ?? false}
        pack={point.saved && point.site ? packStates.value.get(launchPack(point.site)) ?? null : null}
        onToggle={commands.toggleSaved} onRetry={commands.retryPacks} />
      <button type="button" id="point-card-share" class="point-card-share point-close" aria-label="Share" title="Share" onClick={commands.shareView}>
        <Glyph id="share" width={14} height={14} />
      </button>
      <button type="button" id="point-card-full" class="point-card-full point-close" aria-pressed={point.full ? 'true' : 'false'}
        aria-label="Full screen" title="Full screen" onClick={commands.togglePointFull}>
        <Glyph id={point.full ? 'full-screen-exit' : 'full-screen'} width={14} height={14} />
      </button>
      <button type="button" id="point-card-close" class="point-card-close point-close" aria-label="Close point forecast" onClick={commands.closePoint}>
        <Glyph id="close" width={12} height={12} />
      </button>
      <div id="point-body" class="point-body" tabindex={-1} />
      <p class="point-status" role="status" hidden={!point.status}>{point.status}</p>
      {point.expanded && !point.outside && <div class="point-chart-ceiling">
        <Ceiling id="chart-terrain" values={point.card} launch={point.site?.altitude} ground={point.elevationM}
          approx={modelGround(point, true)}
          units={intent.units} reference={intent.reference} select={commands.selectReference} />
      </div>}
      <details id="point-settings" class="point-settings pop">
        <summary id="point-info-trigger" class="point-info-trigger" aria-label="Point details" title={(point.detailLocation ?? point.location) || 'Point details'}>
          <span class="point-info-coords">{point.location}</span>
          {modelRun ? <span class="point-info-model">{modelRun}</span> : null}
          <span class="point-info-glyph" aria-hidden="true">ⓘ</span>
        </summary>
        <div class="point-settings-body pop-body">
          <p class="point-location">{point.detailLocation ?? point.location}</p>
          <p id="point-wind" class="point-wind" role="status" hidden={!point.wind}>{point.wind}</p>
          {point.site ? (
            <p class="point-site">
              {point.site.wind ? <span>{formatWind(point.site.wind, point.site.windEstimated)}</span> : null}
              {launchHref ? <a href={launchHref} target="_blank" rel="noopener">Launch page</a> : null}
              {point.site.ref ? <a href={`https://www.paraglidingearth.com/?site=${point.site.ref}`} target="_blank" rel="noopener noreferrer">ParaglidingEarth</a> : null}
            </p>
          ) : null}
          <details id="point-build-details" onToggle={event => { if ((event.currentTarget as HTMLDetailsElement).open) commands.refreshPointDiagnostics(); }}>
            <summary>Build details</summary>
            <dl id="meta" class="meta" />
          </details>
        </div>
      </details>
    </section>
  );
}
