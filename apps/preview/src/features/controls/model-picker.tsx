import { useState } from 'preact/hooks';
import type { ModelId } from '@av/contracts/publication';
import type { PreviewCommands } from '../../app/preview-commands';
import { fixture } from '../../app/services';
import { lateRun } from '@av/client';
import { deviceAnswered } from '../../platform/discovery';
import { online } from '../../platform/network';
import type { PreviewStore } from '../../stores/app-store';
import { Glyph } from '../../ui/glyphs';
import { modelChip, modelChoices } from './topbar-model';

/** The model chip and its list of models; choosing one closes the list. A model with nothing in the camera shows the go-to arrow. */
export function ModelPicker({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, runAge = store.view.notices.value.runAge, offline = !online.value || deviceAnswered;
  const chip = modelChip(intent.model, forecast.build && !forecast.expired ? forecast.build : null, fixture);
  const choices = modelChoices(chip, fixture);
  // A run the device serves offline, or one the pilot pinned, is the run asked for: only a live latest run reads late.
  // The age text names the forcing run (runCycle); the late mark stays on the cycle its monitoring threshold is tuned to.
  const late = Boolean(runAge && !offline && intent.requestedRun == null && forecast.build && lateRun(forecast.build.manifest.model, forecast.build.manifest.cycle));
  const [away, setAway] = useState<ReadonlySet<ModelId>>(new Set());
  // Read as the list opens (the click lands before it draws) and when the pointer comes back to it, in case the map moved meanwhile.
  const measure = () => setAway(new Set(choices.filter(choice => !commands.modelInView(choice.modelId)).map(choice => choice.modelId)));
  const opened = (event: Event) => { if ((event.currentTarget as HTMLDetailsElement).open) measure(); };
  return (
    <details id="model-picker" class="model-picker pop" onToggle={opened}>
      <summary class="model-selected glass" onClick={measure} data-model={chip.emblem} data-auto={chip.auto ? '' : undefined} data-offline={offline ? '' : undefined} title={chip.km ? `${chip.name} · ${chip.km}` : chip.name}>
        {chip.auto ? <Glyph id="model-auto" class="model-emblem model-emblem-auto" /> : null}
        <span class="model-copy">
          <span class="model-name">{chip.name}</span>
          {/* Its line is kept before the run arrives, so the chip never grows. */}
          <span class="model-run">
            {offline ? <span class="model-offline" role="img" aria-label="Offline" title="Offline"><Glyph id="no-signal" width={11} height={11} /></span> : null}
            {/* Redrawn with `runAge`, which moves on as the run ages. */}
            <span class="model-run-text" data-late={late ? '' : undefined} title={late ? 'Late run' : undefined}>{runAge || '\u00a0'}</span>
          </span>
        </span>
        {chip.km ? <span class="model-res-badge" aria-label={`Approximate resolution ${chip.km}`}>{chip.km}</span> : null}
        <span class="model-caret" aria-hidden="true">▾</span>
      </summary>
      <div id="models" class="models pop-body" role="group" aria-label="Forecast model" onPointerEnter={measure} onFocusIn={measure}>
        {choices.map(choice => (
          <button
            key={choice.modelId} type="button" class="model-button" value={choice.modelId} data-dismiss
            data-away={away.has(choice.modelId) ? '' : undefined}
            aria-pressed={fixture !== null || choice.modelId === intent.model}
            disabled={forecast.mapFailed || forecast.pendingModel !== null}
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
              {away.has(choice.modelId) ? <span class="model-go-to" role="img" aria-label="Go there">↗</span> : null}
              {choice.km ? <span class="model-choice-km">{choice.km}</span> : null}
            </span>
          </button>
        ))}
      </div>
    </details>
  );
}
