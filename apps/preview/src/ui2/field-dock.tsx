import { useRef } from 'preact/hooks';
import type { LayerId } from '@av/contracts/layers';
import type { PreviewCommands } from '../app/preview-commands';
import { fixture } from '../app/services';
import { spectrumGradientCss } from '../features/controls/bottom-dock-model';
import { convergenceLayer, fieldOf, FIELDS, referenceOff, ROW_FIELDS } from '../features/controls/field-overlays';
import { fieldNotes, legendModel } from '../features/controls/legend-model';
import { controlsDisabled, validatedCustomLayer } from '../features/forecast/forecast-model';
import { fieldButton, WEATHER_CHANNELS } from '../layers/channels';
import { isLiftLayer, liftLayerFor } from '../layers/registry';
import type { PreviewStore } from '../stores/app-store';
import { Glyph } from '../ui/glyphs';

type Choice = 'lift' | LayerId;
/** A press this long on a Field names it instead of choosing it, as on the current row. */
const PRESS_MS = 400;

/**
 * The Field dock, in thumb reach above the Clock: the four Fields (one draws at a time), Clouds, Rain, Layers and
 * AGL | MSL. A Field or overlay the model in view lacks is dimmed, and hatched once chosen. The chosen Field's button opens its key.
 */
export function FieldDock({ store, commands, onLayers, onKey }: { store: PreviewStore; commands: PreviewCommands; onLayers: () => void; onKey: () => void }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, wind = store.view.wind.value, sky = store.view.notices.value.skyStatus;
  const notes = fieldNotes(intent, forecast.build, fixture), disabled = controlsDisabled(forecast);
  const chosen: Choice = intent.requestedLayer ?? 'lift', shown = fieldOf(chosen === 'lift' ? null : chosen);
  const available = (field: Choice) => forecast.layers.some(option => option.id === field);
  // Convergence draws as its Terrain and wave switch says, where the build has that layer.
  const drawsAs = (field: Choice): Choice => field !== 'lift' && fieldOf(field) === 'bl-convergence' ? validatedCustomLayer(forecast.build, convergenceLayer(intent.terrainWave)) ?? field : field;
  const ramp = (field: Choice) => {
    const legend = available(field) && forecast.build ? legendModel(forecast.build, field === 'lift' ? liftLayerFor(intent.reference) : drawsAs(field) as LayerId, intent.units, intent.theme) : null;
    return legend ? spectrumGradientCss(legend.stops) : null;
  };
  const expert = FIELDS.find(field => field === shown && !(ROW_FIELDS as readonly string[]).includes(field)) as LayerId | undefined;
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; field: Choice; shown: boolean } | null>(null);
  const refOff = referenceOff(intent.customLayer, intent.windVisible && wind.supported, typeof intent.windHeight === 'number');
  const reference = refOff !== null && intent.customLayer === 'surface-lcl-msl' ? 'msl' : intent.reference;
  const drawn = store.view.overlay.value.displayed?.layer ?? null;
  const prepareLift = (next: 'agl' | 'msl') => { if (!refOff && drawn !== null && isLiftLayer(drawn)) commands.prepareLayer(liftLayerFor(next)); };

  const overlay = (key: 'clouds' | 'rain', on: boolean) => {
    const channel = WEATHER_CHANNELS[key], active = on && !intent.peeking && !disabled, state = active ? sky[key] : undefined;
    const away = state === 'unavailable' ? `${channel.title} unavailable here` : null;
    return (
      <button key={key} id={channel.id} type="button" class="u2-dock-btn" data-elsewhere={away ? '' : undefined}
        aria-pressed={active} aria-busy={state === 'loading' || undefined} aria-label={channel.title} aria-description={away ?? undefined}
        title={away ? `${away} (${channel.shortcut})` : `${channel.title} (${channel.shortcut})`} aria-keyshortcuts={channel.shortcut} disabled={disabled}
        onPointerEnter={event => { if (event.pointerType !== 'touch' && !on) commands.prepareWeatherChannel(key); }}
        onClick={() => commands.toggleWeatherLayer(key)}>
        <Glyph id={channel.glyph} width={22} height={22} />
      </button>
    );
  };

  return (
    <div id="field-row" class="u2-dock" role="group" aria-label="Forecast field and overlays">
      <div id="layer-picker" class="u2-fields" role="group" aria-label="Forecast field">
        {ROW_FIELDS.map(field => {
          const has = available(field), selected = field === shown, record = fieldButton(field), fill = ramp(field);
          return (
            <button key={field} type="button" class="u2-dock-btn u2-field" data-field={field} data-elsewhere={has ? undefined : ''}
              aria-pressed={selected} aria-label={record.title} title={record.shortcut ? `${record.title} (${record.shortcut})` : record.title}
              aria-description={selected && !has ? notes.field : undefined} aria-keyshortcuts={record.shortcut} disabled={disabled}
              onPointerEnter={event => { if (event.pointerType !== 'touch' && has) commands.prepareLayer(field); }}
              onPointerDown={event => {
                if (disabled || event.pointerType !== 'touch') return;
                if (has) commands.prepareLayer(field);
                const held = { field, shown: false, timer: setTimeout(() => { held.shown = true; commands.hint(record.title); }, PRESS_MS) };
                press.current = held;
              }}
              onPointerUp={() => { if (press.current) clearTimeout(press.current.timer); }}
              onPointerCancel={() => { if (press.current) clearTimeout(press.current.timer); press.current = null; }}
              onContextMenu={event => event.preventDefault()}
              onClick={() => {
                const held = press.current; press.current = null;
                if (held?.shown && held.field === field) return;
                // The chosen Field's button is its key: the ramp's numbers, opacity and what the Field is.
                if (selected) onKey(); else commands.selectLayer(field);
              }}>
              {field === 'star-rating' ? <Glyph id="star" class="star-glyph" width={22} height={22} /> : record.glyph && <Glyph id={record.glyph} width={22} height={22} />}
              <span class="u2-ramp" style={fill ? { '--swatch-bg': fill } : undefined} aria-hidden="true" />
            </button>
          );
        })}
      </div>
      <i class="u2-dock-rule" aria-hidden="true" />
      {overlay('clouds', intent.cloudsVisible)}
      {overlay('rain', intent.rainVisible)}
      <button id="layers-open" type="button" class="u2-dock-btn" aria-haspopup="dialog" data-elsewhere={expert && !available(expert) ? '' : undefined}
        aria-label={expert ? `Layers · ${fieldButton(expert).title}` : 'Layers'} title="Layers" aria-pressed={expert ? true : undefined} onClick={onLayers}>
        <Glyph id="field" width={22} height={22} />
        {expert ? <span class="u2-ramp" style={ramp(expert) ? { '--swatch-bg': ramp(expert)! } : undefined} aria-hidden="true" /> : null}
      </button>
      <div class="u2-ref" role="group" aria-label="Altitude reference">
        {refOff ? <span id="reference-off" class="sr-only">{refOff}</span> : null}
        {(['agl', 'msl'] as const).map(next => (
          <button key={next} type="button" aria-pressed={reference === next} aria-disabled={refOff ? 'true' : undefined} aria-describedby={refOff ? 'reference-off' : undefined}
            disabled={disabled} title={refOff ?? (next === 'agl' ? 'Above ground level (A)' : 'Above mean sea level (A)')}
            onPointerEnter={() => prepareLift(next)} onPointerDown={() => prepareLift(next)}
            onClick={() => { if (refOff) commands.hint(refOff); else if (reference !== next) commands.selectReference(next); }}>{next.toUpperCase()}</button>
        ))}
      </div>
    </div>
  );
}
