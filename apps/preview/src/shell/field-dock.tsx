import { useEffect, useRef } from 'preact/hooks';
import type { LayerId } from '@av/contracts/layers';
import type { PreviewCommands } from '../app/preview-commands';
import { fixture } from '../app/services';
import { convergenceLayer, fieldOf, FIELDS, ROW_FIELDS } from '../features/controls/field-overlays';
import { fieldNotes, legendModel, spectrumGradientCss } from '../features/controls/legend-model';
import { controlsDisabled, validatedCustomLayer } from '../features/forecast/forecast-model';
import { climbGradient, ridgeStatus } from '../features/ridge/ridge-status';
import { fieldButton, WEATHER_CHANNELS } from '../layers/channels';
import { liftLayerFor } from '../layers/registry';
import type { PreviewStore } from '../stores/app-store';
import { Glyph } from '../ui/glyphs';
import { LONG_PRESS_MS } from './gesture-tokens';

type Choice = 'lift' | LayerId;
/** A press this long on a Field names it instead of choosing it. */
const PRESS_MS = LONG_PRESS_MS;

/** A Field's colour ramp as a CSS gradient, or null where the model in view lacks the Field. Convergence draws as its Terrain and wave switch says, where the build has that layer. */
function fieldRamp(store: PreviewStore, field: Choice): string | null {
  const intent = store.view.intent.value, { build, layers } = store.view.forecast.value;
  if (!build || !layers.some(option => option.id === field)) return null;
  const drawn = field === 'lift' ? liftLayerFor(intent.reference) : fieldOf(field) === 'bl-convergence' ? validatedCustomLayer(build, convergenceLayer(intent.terrainWave)) ?? field : field;
  const legend = legendModel(build, drawn, intent.units, intent.theme);
  return legend ? spectrumGradientCss(legend.stops) : null;
}

/** Why the Field on screen draws nothing in this view (Cloud base with no cloud to find); empty when it draws. */
const drawsNothing = (store: PreviewStore): string =>
  store.view.overlay.value.displayed?.layer === 'surface-lcl-msl' && store.view.intent.value.liftVisible ? store.view.notices.value.cloudNote : '';

/** The chosen Field's ramp along the Clock's top edge, low to high; faint while the Field is hidden or draws nothing in view. */
export function ClockRamp({ store }: { store: PreviewStore }) {
  const intent = store.view.intent.value, fill = intent.ridge ? climbGradient : fieldRamp(store, intent.requestedLayer ?? 'lift');
  return <i class="sh-clock-ramp" data-muted={intent.liftVisible && !intent.peeking && !(intent.ridge ? ridgeStatus(store) : drawsNothing(store)) ? undefined : ''} style={fill ? { '--swatch-bg': fill } : undefined} aria-hidden="true" />;
}

/**
 * The Field dock, in thumb reach above the Clock: the four Fields (one draws at a time), Clouds, Rain and Layers.
 * A Field or overlay the model in view lacks is dimmed, and hatched once chosen. The chosen Field's button opens its key;
 * Clouds and Precip toggle on any tap but one on an active overlay's caret corner, which opens its key.
 */
export function FieldDock({ store, commands, loading = null, onLayers, onKey }: { store: PreviewStore; commands: PreviewCommands; loading?: 'layers' | 'key' | 'clouds' | 'rain' | null; onLayers: () => void; onKey: (overlay?: 'clouds' | 'rain') => void }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, sky = store.view.notices.value.skyStatus;
  const notes = fieldNotes(intent, forecast.build, fixture), disabled = controlsDisabled(forecast);
  const chosen: Choice = intent.requestedLayer ?? 'lift', shown = fieldOf(chosen === 'lift' ? null : chosen);
  const available = (field: Choice) => forecast.layers.some(option => option.id === field);
  const ramp = (field: Choice) => fieldRamp(store, field);
  const expert = intent.ridge ? undefined : FIELDS.find(field => field === shown && !(ROW_FIELDS as readonly string[]).includes(field)) as LayerId | undefined;
  const nothing = drawsNothing(store), why = intent.ridge ? ridgeStatus(store) : expert ? nothing || null : null, layersRamp = intent.ridge ? climbGradient : expert ? ramp(expert) : null;
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; key: Choice | 'clouds' | 'rain'; shown: boolean } | null>(null);
  useEffect(() => () => { if (press.current) clearTimeout(press.current.timer); }, []);
  const endPress = () => { if (press.current) clearTimeout(press.current.timer); };
  const pressHandlers = (key: Choice | 'clouds' | 'rain', tip: string, prepare?: () => void) => ({
    onPointerDown: (event: PointerEvent) => {
      press.current = null;
      if (disabled || event.pointerType !== 'touch') return;
      prepare?.();
      const held = { key, shown: false, timer: setTimeout(() => { held.shown = true; commands.hint(tip); }, PRESS_MS) };
      press.current = held;
    },
    onPointerUp: endPress,
    onPointerCancel: () => { endPress(); press.current = null; },
    onPointerLeave: endPress,
    onContextMenu: (event: Event) => event.preventDefault()
  });

  const overlay = (key: 'clouds' | 'rain', on: boolean) => {
    const channel = WEATHER_CHANNELS[key], title = channel.title ?? channel.shortLabel;
    const active = on && !intent.peeking && !disabled, state = active ? sky[key] : undefined;
    const away = state === 'unavailable' ? `${title} unavailable here` : null;
    const tip = away ?? title;
    return (
      <button key={key} id={channel.id} type="button" class="sh-dock-btn" data-key={active ? '' : undefined} data-elsewhere={away ? '' : undefined}
        aria-pressed={active} aria-busy={state === 'loading' || loading === key || undefined}
        aria-label={title} aria-description={away ?? undefined}
        title={`${tip} (${channel.shortcut})`} aria-keyshortcuts={channel.shortcut} disabled={disabled}
        onPointerEnter={event => { if (event.pointerType !== 'touch' && !on) commands.prepareWeatherChannel(key); }}
        {...pressHandlers(key, tip, on ? undefined : () => commands.prepareWeatherChannel(key))}
        onClick={event => {
          const held = press.current; press.current = null;
          if (held?.shown && held.key === key) return;
          // An on/off switch keeps its one tap; only its caret corner opens the key (the Field key keeps the legend for keyboards).
          if (active && (event.target as Element).closest('.sh-key-hit')) onKey(key); else commands.toggleWeatherLayer(key);
        }}>
        <Glyph id={channel.glyph} width={22} height={22} />
        {active ? <i class="sh-key-hit" title="Key" aria-hidden="true" /> : null}
      </button>
    );
  };

  return (
    <div id="field-dock" class="sh-dock" role="group" aria-label="Forecast field and overlays">
      <div id="layer-picker" class="sh-fields" role="group" aria-label="Forecast field">
        {ROW_FIELDS.map(field => {
          const has = available(field), selected = !intent.ridge && field === shown, record = fieldButton(field), fill = ramp(field);
          // Dry top's key has no line saying what it is: its tooltip, and a long press, do.
          const tip = field === 'lift' ? `${record.title} · ${record.detail(forecast.build)}` : record.title;
          return (
            <button key={field} type="button" class="sh-dock-btn" data-field={field} data-key={selected ? '' : undefined} data-elsewhere={has ? undefined : ''}
              aria-pressed={selected} aria-haspopup={selected ? 'dialog' : undefined} aria-label={selected ? `${record.title} · key and opacity` : record.title} title={record.shortcut ? `${tip} (${record.shortcut})` : tip}
              aria-description={selected && !has ? notes.field : undefined} aria-keyshortcuts={record.shortcut} disabled={disabled}
              onPointerEnter={event => { if (event.pointerType !== 'touch' && has) commands.prepareLayer(field); }}
              {...pressHandlers(field, tip, has ? () => commands.prepareLayer(field) : undefined)}
              onClick={() => {
                const held = press.current; press.current = null;
                if (held?.shown && held.key === field) return;
                // The chosen Field's button is its key: the ramp's numbers, opacity and what the Field is.
                if (selected) onKey(); else commands.selectLayer(field);
              }}>
              {field === 'star-rating' ? <Glyph id="star" width={22} height={22} /> : record.glyph && <Glyph id={record.glyph} width={22} height={22} />}
              <span class="sh-ramp" style={fill ? { '--swatch-bg': fill } : undefined} aria-hidden="true" />
            </button>
          );
        })}
      </div>
      <i class="sh-dock-rule" aria-hidden="true" />
      {overlay('clouds', intent.cloudsVisible)}
      {overlay('rain', intent.rainVisible)}
      <button id="layers-open" type="button" class="sh-dock-btn" aria-haspopup="dialog" data-elsewhere={why || (!intent.ridge && expert && !available(expert)) ? '' : undefined}
        aria-label={intent.ridge ? 'Layers · Ridge' : expert ? `Layers · ${fieldButton(expert).title}` : 'Layers'} aria-description={why ?? undefined} title={why ?? 'Layers'} aria-pressed={expert || intent.ridge ? true : undefined} aria-busy={loading === 'layers' || loading === 'key' || undefined} onClick={onLayers}>
        <Glyph id="field" width={22} height={22} />
        {expert || intent.ridge ? <span class="sh-ramp" style={layersRamp ? { '--swatch-bg': layersRamp } : undefined} aria-hidden="true" /> : null}
      </button>
    </div>
  );
}
