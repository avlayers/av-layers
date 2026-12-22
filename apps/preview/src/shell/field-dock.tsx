import { useEffect, useRef } from 'preact/hooks';
import { AUTO_MODEL_ID } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { PreviewCommands } from '../app/preview-commands';
import { fixture } from '../app/services';
import { convergenceLayer, fieldOf, ROW_FIELDS, type Field } from '../features/controls/field-overlays';
import { fieldNotes, legendModel, spectrumGradientCss, visibilitySwatches } from '../features/controls/legend-model';
import { controlsDisabled, validatedCustomLayer } from '../features/forecast/forecast-model';
import { climbGradient, RIDGE_EXPERIMENTAL_LABEL, ridgeStatus } from '../features/ridge/ridge-status';
import { fieldButton, WEATHER_CHANNELS } from '../layers/channels';
import { liftLayerFor } from '../layers/registry';
import type { PreviewStore } from '../stores/app-store';
import { Glyph } from '../ui/glyphs';
import { LONG_PRESS_MS } from './gesture-tokens';

type Choice = Field | 'ridge';
/** A press this long on a Field names it instead of choosing it. */
const PRESS_MS = LONG_PRESS_MS;

/** A Field's colour ramp as a CSS gradient, or null where the model in view lacks the Field. Convergence draws as its Terrain and wave switch says, where the build has that layer. */
function fieldRamp(store: PreviewStore, field: 'lift' | LayerId): string | null {
  const intent = store.view.intent.value, { build, layers } = store.view.forecast.value;
  if (field === 'visibility' && intent.model === AUTO_MODEL_ID && !fixture) {
    return spectrumGradientCss(visibilitySwatches(intent.theme).map(color => ({ color, label: '' })));
  }
  if (!build || !layers.some(option => option.id === field)) return null;
  const drawn = field === 'lift' ? liftLayerFor(intent.reference) : fieldOf(field) === 'bl-convergence' ? validatedCustomLayer(build, convergenceLayer(intent.terrainWave)) ?? field : field;
  const legend = legendModel(build, drawn, intent.units, intent.theme);
  return legend ? spectrumGradientCss(legend.stops) : null;
}

type Prepare = () => ReturnType<PreviewCommands['prepareLayer']>;

/** Cancel a sweep before it fetches, and a longer hover or press when abandoned. */
export function useFieldIntent() {
  const stop = useRef<ReturnType<Prepare>>(undefined);
  const cancel = () => { stop.current?.(); stop.current = undefined; };
  useEffect(() => cancel, []);
  const press = (prepare?: Prepare) => { cancel(); stop.current = prepare?.(); };
  return {
    enter(event: PointerEvent, prepare?: Prepare) {
      if (event.pointerType === 'touch' || !prepare) return;
      cancel();
      const timer = setTimeout(() => press(prepare), 80);
      stop.current = () => clearTimeout(timer);
    },
    press, cancel
  };
}

/** Both pickers select Ridge independently of the scalar Field retained underneath it. */
export function fieldChoice(store: PreviewStore, commands: PreviewCommands, field: Choice, missing: string) {
  const intent = store.view.intent.value, record = fieldButton(field);
  const selected = field === (intent.ridge ? 'ridge' : fieldOf(intent.requestedLayer ?? null));
  const status = field === 'ridge' ? ridgeStatus(store) : null;
  const autoVisibility = field === 'visibility' && intent.model === AUTO_MODEL_ID && !fixture;
  const has = field === 'ridge' ? !status : autoVisibility || store.view.forecast.value.layers.some(option => option.id === field);
  const fill = field === 'ridge' ? climbGradient : fieldRamp(store, field);
  const note = status ?? (selected && !has && missing ? missing : undefined);
  const prepare = field !== 'ridge' && has ? () => commands.prepareLayer(field) : undefined;
  const choose = () => {
    if (field !== 'ridge') return commands.selectLayer(field);
    commands.selectRidge();
    if (status) commands.hint(status);
  };
  return { record, selected, has, note, fill, prepare, choose };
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
  const notes = fieldNotes(intent, forecast.build, fixture, forecast.resolving), disabled = controlsDisabled(forecast);
  const shown = intent.ridge ? null : fieldOf(intent.requestedLayer ?? null);
  const expert = shown && !ROW_FIELDS.some(field => field === shown) ? fieldChoice(store, commands, shown, notes.field) : null;
  const why = (expert && drawsNothing(store)) || undefined;
  const fields = useFieldIntent();
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; key: Choice | 'clouds' | 'rain'; shown: boolean } | null>(null);
  useEffect(() => () => { if (press.current) clearTimeout(press.current.timer); }, []);
  const endPress = () => { if (press.current) clearTimeout(press.current.timer); };
  const pressHandlers = (key: Choice | 'clouds' | 'rain', tip: string, prepare?: Prepare) => ({
    onPointerDown: (event: PointerEvent) => {
      endPress(); press.current = null;
      if (disabled || event.pointerType !== 'touch') return;
      fields.press(prepare);
      const held = { key, shown: false, timer: setTimeout(() => { fields.cancel(); held.shown = true; commands.hint(tip); }, PRESS_MS) };
      press.current = held;
    },
    onPointerUp: endPress,
    onPointerCancel: () => { endPress(); fields.cancel(); press.current = null; },
    // Touch leaves on release, before the click can claim the preview.
    onPointerLeave: (event: PointerEvent) => { endPress(); if (event.pointerType !== 'touch' || event.buttons) fields.cancel(); },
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
          const { has, selected, record, fill, note, prepare, choose } = fieldChoice(store, commands, field, notes.field);
          const tip = field === 'lift' ? `${record.title} · ${record.detail(forecast.build)}` : field === 'ridge' && note ? note : record.experimental ? `${record.title} · ${RIDGE_EXPERIMENTAL_LABEL}` : record.title;
          const action = field === 'ridge' ? 'key' : 'key and opacity';
          return (
            <button key={field} type="button" class="sh-dock-btn" data-field={field} data-key={selected ? '' : undefined} data-elsewhere={has ? undefined : ''}
              aria-pressed={selected} aria-haspopup={selected ? 'dialog' : undefined} aria-label={selected ? `${record.title} · ${action}` : record.title} title={record.shortcut ? `${tip} (${record.shortcut})` : tip}
              aria-description={note} aria-keyshortcuts={record.shortcut} aria-busy={selected && loading === 'key' || undefined} disabled={disabled}
              onPointerEnter={event => fields.enter(event, prepare)}
              {...pressHandlers(field, tip, prepare)}
              onClick={() => {
                const held = press.current; press.current = null;
                if (held?.shown && held.key === field) return;
                if (selected) onKey(); else choose();
                fields.cancel();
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
      <button id="layers-open" type="button" class="sh-dock-btn" aria-haspopup="dialog" data-elsewhere={why || (expert && !expert.has) ? '' : undefined}
        aria-label={expert ? `Layers · ${expert.record.title}` : 'Layers'} aria-description={why} title={why ?? 'Layers'} aria-pressed={expert ? true : undefined} aria-busy={loading === 'layers' || expert && loading === 'key' || undefined} onClick={onLayers}>
        <Glyph id="field" width={22} height={22} />
        {expert ? <span class="sh-ramp" style={expert.fill ? { '--swatch-bg': expert.fill } : undefined} aria-hidden="true" /> : null}
      </button>
    </div>
  );
}
