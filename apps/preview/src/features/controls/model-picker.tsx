import { useState } from 'preact/hooks';
import type { ModelId } from '@av/contracts/publication';
import type { PreviewCommands } from '../../app/preview-commands';
import { heldModels } from '../../app/pack-wiring';
import { fixture } from '../../app/services';
import { lateRun } from '@av/client';
import { online } from '../../platform/network';
import type { PreviewView } from '../../stores/app-store';
import { useSelect } from '../../stores/use-select';
import { Glyph } from '../../ui/glyphs';
import { deviceHeldModels, modelChip, modelChoices, modelRunInfo } from './topbar-model';

/** The model chip and its list of models; choosing one closes the list. A model with nothing in the camera shows the go-to arrow. */
export function ModelPicker({ view, commands }: { readonly view: Pick<PreviewView, 'intent' | 'forecast' | 'notices'>; readonly commands: Pick<PreviewCommands, 'modelInView' | 'selectModel'> }) {
  const { model, pinned, build, disabled, runAge, isOnline, held } = useSelect(() => {
    const intent = view.intent.value, forecast = view.forecast.value;
    return {
      model: intent.model,
      pinned: Boolean(intent.requestedRun),
      build: forecast.build && !forecast.expired ? forecast.build : null,
      // A second choice during a load replaces the first.
      disabled: forecast.mapFailed,
      runAge: view.notices.value.runAge,
      isOnline: online.value,
      held: heldModels.value
    };
  });
  const offline = !isOnline || Boolean(build?.fromDevice);
  const chip = modelChip(model, build, fixture);
  const choices = modelChoices(chip, fixture, deviceHeldModels(held, build));
  // Show late state past lateAfterHours on both latest and pinned runs; forcing vs build cycle is named in the tooltip and popover.
  const late = Boolean(runAge && build && lateRun(build.manifest.model, build.manifest.cycle));
  const runInfo = runAge ? modelRunInfo(build, pinned, late) : null;
  const [away, setAway] = useState<ReadonlySet<ModelId>>(new Set());
  // Read as the list opens (the click lands before it draws) and when the pointer comes back to it, in case the map moved meanwhile.
  const measure = () => setAway(new Set(choices.filter(choice => !commands.modelInView(choice.modelId)).map(choice => choice.modelId)));
  const opened = (event: Event) => { if ((event.currentTarget as HTMLDetailsElement).open) measure(); };
  return (
    <details id="model-picker" class="model-picker pop" onToggle={opened}>
      <summary class="model-selected glass" onClick={measure} data-offline={offline ? '' : undefined} title={chip.km ? `${chip.name} · ${chip.km}` : chip.name}>
        {chip.auto ? <Glyph id="model-auto" class="model-emblem model-emblem-auto" /> : null}
        <span class="model-copy">
          <span class="model-name">{chip.name}</span>
          {/* Its line is kept before the run arrives, so the chip never grows. */}
          <span class="model-run">
            {offline ? <span class="model-offline" role="img" aria-label="Offline" title="Offline"><Glyph id="no-signal" width={11} height={11} /></span> : null}
            {/* Redrawn with `runAge`, which moves on as the run ages. */}
            <span class="model-run-text" data-late={late ? '' : undefined} title={runInfo?.title}>{runAge || '\u00a0'}</span>
          </span>
        </span>
        {chip.km ? <span class="model-res-badge" aria-label={`Approximate resolution ${chip.km}`}>{chip.km}</span> : null}
        <span class="model-caret" aria-hidden="true">▾</span>
      </summary>
      <div id="models" class="models pop-body" role="group" aria-label="Forecast model" onPointerEnter={measure} onFocusIn={measure}>
        {runInfo ? (
          <div class="model-run-meta" data-late={late ? '' : undefined} data-pinned={pinned ? '' : undefined}>
            <span class="model-run-status">{runInfo.status}</span>
            {runInfo.cycles ? <span class="model-run-cycles">{runInfo.cycles}</span> : null}
          </div>
        ) : null}
        {choices.map(choice => (
          <button
            key={choice.modelId} type="button" class="model-button" value={choice.modelId} data-dismiss
            data-away={away.has(choice.modelId) ? '' : undefined}
            data-held={choice.held ? '' : undefined}
            data-unavailable={offline && !choice.held ? '' : undefined}
            aria-pressed={fixture !== null || choice.modelId === model}
            disabled={disabled}
            onClick={() => commands.selectModel(choice.modelId)}
          >
            <span class="model-choice-lead">
              <Glyph id={choice.auto ? 'model-auto' : 'model'} class={choice.auto ? 'model-emblem model-emblem-auto' : 'model-emblem'} />
              <span class="model-choice-copy">
                <span class="model-choice-title">{choice.label}</span>
                {choice.subtitle ? <span class="model-choice-sub">{choice.subtitle}</span> : null}
              </span>
            </span>
            <span class="model-choice-end">
              {choice.held ? <span class="model-held" role="img" aria-label="On device" title="On device"><Glyph id="offline" width={12} height={12} /></span> : null}
              {away.has(choice.modelId) ? <span class="model-go-to" role="img" aria-label="Go there">↗</span> : null}
              {choice.km ? <span class="model-choice-km">{choice.km}</span> : null}
            </span>
          </button>
        ))}
      </div>
    </details>
  );
}
