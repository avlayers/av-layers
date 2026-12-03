import { FORECAST_DISCLAIMER } from '@av/contracts/safety';
import type { PreviewCommands } from '../../app/preview-commands';
import { fixture } from '../../app/services';
import type { PreviewStore } from '../../stores/app-store';
import { Glyph } from '../../ui/glyphs';
import { modelChip, modelChoices } from './topbar-model';

/** The model chip and its list of models; choosing one closes the list. */
export function ModelPicker({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, runAge = store.view.notices.value.runAge;
  const chip = modelChip(intent.model, forecast.build && !forecast.expired ? forecast.build : null, fixture);
  return (
    <details id="model-picker" class="model-picker pop">
      <summary class="model-selected glass" data-model={chip.emblem} data-auto={chip.auto ? '' : undefined} title={chip.km ? `${chip.name} · ${chip.km}` : chip.name}>
        {chip.auto ? <Glyph id="model-auto" class="model-emblem model-emblem-auto" /> : null}
        <span class="model-copy">
          <span class="model-name">{chip.name}</span>
          {runAge ? <span class="model-run">{runAge}</span> : null}
        </span>
        {chip.km ? <span class="model-res-badge" aria-label={`Approximate resolution ${chip.km}`}>{chip.km}</span> : null}
        <span class="model-caret" aria-hidden="true">▾</span>
      </summary>
      <div id="models" class="models glass" role="toolbar" aria-label="Forecast model">
        {modelChoices(chip, fixture).map(choice => (
          <button
            key={choice.modelId} type="button" class="model-button" value={choice.modelId}
            aria-pressed={fixture !== null || choice.modelId === intent.model}
            disabled={forecast.mapFailed || forecast.pendingModel !== null}
            onClick={event => {
              const details = (event.currentTarget as HTMLElement).closest('details');
              if (details) details.open = false;
              commands.selectModel(choice.modelId);
            }}
          >
            <span class="model-choice-lead">
              <Glyph id={choice.auto ? 'model-auto' : 'model'} class={choice.auto ? 'model-emblem model-emblem-auto' : 'model-emblem'} />
              <span class="model-choice-copy">
                <span class="model-choice-title">{choice.label}</span>
                {choice.subtitle ? <span class="model-choice-sub">{choice.subtitle}</span> : null}
              </span>
            </span>
            {choice.km ? <span class="model-choice-km">{choice.km}</span> : null}
          </button>
        ))}
        <p class="model-disclaimer">{FORECAST_DISCLAIMER}</p>
      </div>
    </details>
  );
}
