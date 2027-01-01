import { useEffect, useRef } from 'preact/hooks';
import { AUTO_MODEL_ID } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { PreviewCommands } from '../app/preview-commands';
import { fixture } from '../app/services';
import { CLOUD_COVER_OVERLAY, cloudsPrecluded, convergenceLayer, fieldOf, ROW_FIELDS, type Field } from '../features/controls/field-overlays';
import { fieldNotes, legendModel, spectrumGradientCss, visibilitySwatches } from '../features/controls/legend-model';
import { xcSolarNight } from '../features/controls/notices-model';
import { controlsDisabled, validatedCustomLayer } from '../features/forecast/forecast-model';
import { climbGradient, RIDGE_EXPERIMENTAL_LABEL, ridgeStatusFor } from '../features/ridge/ridge-status';
import { xcGradient, xcStatusFor } from '../features/xc/xc-status';
import { effectiveMapTheme } from '../features/map/basemap';
import { fieldButton, WEATHER_CHANNELS } from '../layers/channels';
import { liftLayerFor } from '../layers/registry';
import type { PreviewIntent, PreviewView } from '../stores/app-store';
import { useSelect } from '../stores/use-select';
import { Glyph } from '../ui/glyphs';
import { LONG_PRESS_MS } from './gesture-tokens';

type Choice = Field | 'ridge' | 'xc-distance';
/** A press this long on a Field names it instead of choosing it. */
const PRESS_MS = LONG_PRESS_MS;

export type FieldView = Pick<PreviewView, 'intent' | 'forecast' | 'notices' | 'overlay'>;
export type FieldCommands = Pick<PreviewCommands, 'prepareLayer' | 'selectLayer' | 'selectRidge' | 'selectXcDistance' | 'hint'>;
type DockCommands = FieldCommands & Pick<PreviewCommands, 'prepareWeatherChannel' | 'toggleWeatherLayer'>;

export const specialField = (intent: Pick<PreviewIntent, 'ridge' | 'xcDistance'>) =>
  intent.ridge ? 'ridge' : intent.xcDistance ? 'xc-distance' : null;

/** The dock, Layers and the Clock show one selection, even while Ridge keeps the scalar layer underneath. */
export function fieldSelection(view: FieldView) {
  const intent = view.intent.value, forecast = view.forecast.value, notices = view.notices.value;
  const selected: Choice | null = specialField(intent) ?? fieldOf(intent.requestedLayer);
  return {
    selected, model: intent.model, reference: intent.reference, terrainWave: intent.terrainWave, units: intent.units,
    theme: effectiveMapTheme(intent.theme, intent.satelliteActive),
    ridge: intent.ridge, xcDistance: intent.xcDistance, requestedLayer: intent.requestedLayer,
    liftVisible: intent.liftVisible, peeking: intent.peeking, build: forecast.build, layers: forecast.layers,
    ridgeFar: notices.ridgeFar, ridgeFailed: notices.ridgeFailed, xcFailed: notices.xcFailed,
    cloudNote: intent.liftVisible && view.overlay.value.displayed?.layer === 'surface-lcl-msl' ? notices.cloudNote : ''
  };
}
type Selection = ReturnType<typeof fieldSelection>;

/** A Field's colour ramp as a CSS gradient, or null where the model in view lacks the Field. Convergence draws as its Terrain and wave switch says, where the build has that layer. */
function fieldRampFor(snap: Selection, field: 'lift' | LayerId | 'ridge' | 'xc-distance'): string | null {
  if (field === 'ridge') return climbGradient;
  if (field === 'xc-distance') return xcGradient;
  if (field === 'visibility' && snap.model === AUTO_MODEL_ID && !fixture) {
    return spectrumGradientCss(visibilitySwatches(snap.theme).map(color => ({ color, label: '' })));
  }
  if (!snap.build || !snap.layers.some(option => option.id === field)) return null;
  const drawn = field === 'lift' ? liftLayerFor(snap.reference) : fieldOf(field) === 'bl-convergence' ? validatedCustomLayer(snap.build, convergenceLayer(snap.terrainWave)) ?? field : field;
  const legend = legendModel(snap.build, drawn, snap.units, snap.theme);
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

export function fieldChoice(snap: Selection, commands: FieldCommands, field: Choice, missing: string) {
  const record = fieldButton(field);
  const selected = field === snap.selected;
  const status = field === 'ridge' ? ridgeStatusFor(snap.ridge, snap.ridgeFar, snap.ridgeFailed)
    : field === 'xc-distance' ? xcStatusFor(Boolean(snap.xcDistance), snap.xcFailed) : null;
  const fatalXc = snap.xcFailed === 'not-ready' || snap.xcFailed === 'failed' || snap.xcFailed === 'offline';
  const autoVisibility = field === 'visibility' && snap.model === AUTO_MODEL_ID && !fixture;
  const has = field === 'ridge' ? !status
    : field === 'xc-distance' ? Boolean(snap.build) && !fixture && !fatalXc
    : autoVisibility || snap.layers.some(option => option.id === field);
  const fill = fieldRampFor(snap, field);
  const note = status ?? (selected && !has && missing ? missing : undefined);
  const prepare = field !== 'ridge' && field !== 'xc-distance' && has ? () => commands.prepareLayer(field) : undefined;
  const choose = () => {
    if (field === 'xc-distance') { commands.selectXcDistance(); if (status) commands.hint(status); return; }
    if (field !== 'ridge') return commands.selectLayer(field);
    commands.selectRidge();
    if (status) commands.hint(status);
  };
  return { record, selected, has, note, fill, prepare, choose };
}

/** The chosen Field's ramp along the Clock's top edge, low to high and faint while hidden or unavailable. */
export function ClockRamp({ view }: { view: FieldView }) {
  const snap = useSelect(() => {
    const selection = fieldSelection(view);
    const xcMuted = selection.xcDistance && (Boolean(xcStatusFor(true, selection.xcFailed))
      || (view.intent.value.xcWindow !== 'hour' && xcSolarNight(view.forecast.value)));
    return { ...selection, xcMuted };
  });
  const fill = fieldRampFor(snap, specialField(snap) ?? snap.requestedLayer ?? 'lift');
  return <i class="sh-clock-ramp" data-muted={snap.liftVisible && !snap.peeking && !(snap.ridge ? ridgeStatusFor(snap.ridge, snap.ridgeFar, snap.ridgeFailed) : snap.xcDistance ? snap.xcMuted : snap.cloudNote) ? undefined : ''} style={fill ? { '--swatch-bg': fill } : undefined} aria-hidden="true" />;
}

/**
 * The Field dock, in thumb reach above the Clock: the four Fields (one draws at a time), Clouds, Rain and Layers.
 * A Field or overlay the model in view lacks is dimmed, and hatched once chosen. The chosen Field's button opens its key;
 * Clouds and Precip toggle on any tap but one on an active overlay's caret corner, which opens its key.
 */
export function FieldDock({ view, commands, loading = null, onLayers, onKey }: { view: FieldView; commands: DockCommands; loading?: 'layers' | 'key' | 'clouds' | 'rain' | null; onLayers: () => void; onKey: (overlay?: 'clouds' | 'rain') => void }) {
  const snap = useSelect(() => {
    const intent = view.intent.value, forecast = view.forecast.value, sky = view.notices.value.skyStatus;
    return {
      ...fieldSelection(view), expired: forecast.expired, mapFailed: forecast.mapFailed,
      pendingModel: forecast.pendingModel, resolving: forecast.resolving, customLayer: intent.customLayer,
      xcWindow: intent.xcWindow, cloudsVisible: intent.cloudsVisible, rainVisible: intent.rainVisible,
      skyClouds: sky.clouds, skyRain: sky.rain
    };
  });
  const notes = fieldNotes(snap, snap.build, fixture, snap.resolving), disabled = controlsDisabled(snap);
  const shown = snap.selected;
  const expert = shown && shown !== 'ridge' && !ROW_FIELDS.some(field => field === shown) ? fieldChoice(snap, commands, shown, notes.field) : null;
  const why = (expert && (expert.note ?? snap.cloudNote)) || undefined;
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
    const precluded = key === 'clouds' && cloudsPrecluded(snap);
    const active = !precluded && on && !snap.peeking && !disabled, state = active ? (key === 'clouds' ? snap.skyClouds : snap.skyRain) : undefined;
    const away = precluded ? CLOUD_COVER_OVERLAY : state === 'unavailable' ? `${title} unavailable here` : null;
    const tip = away ?? title;
    return (
      <button key={key} id={channel.id} type="button" class="sh-dock-btn" data-key={active ? '' : undefined} data-elsewhere={away ? '' : undefined}
        aria-pressed={active} aria-busy={state === 'loading' || loading === key || undefined}
        aria-label={title} aria-description={away ?? undefined}
        title={`${tip} (${channel.shortcut})`} aria-keyshortcuts={channel.shortcut} disabled={disabled}
        onPointerEnter={event => { if (event.pointerType !== 'touch' && !on && !precluded) commands.prepareWeatherChannel(key); }}
        {...pressHandlers(key, tip, on || precluded ? undefined : () => commands.prepareWeatherChannel(key))}
        onClick={event => {
          const held = press.current; press.current = null;
          if (held?.shown && held.key === key) return;
          // An on/off switch keeps its one tap; only its caret corner opens the key (the Field key keeps the legend for keyboards).
          if (active && event.target instanceof Element && event.target.closest('.sh-key-hit')) onKey(key); else commands.toggleWeatherLayer(key);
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
          const { has, selected, record, fill, note, prepare, choose } = fieldChoice(snap, commands, field, notes.field);
          const tip = field === 'lift' ? `${record.title} · ${record.detail(snap.build)}` : field === 'ridge' && note ? note : record.experimental ? `${record.title} · ${RIDGE_EXPERIMENTAL_LABEL}` : record.title;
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
      {overlay('clouds', snap.cloudsVisible)}
      {overlay('rain', snap.rainVisible)}
      <button id="layers-open" type="button" class="sh-dock-btn" aria-haspopup="dialog" data-key={expert ? '' : undefined} data-elsewhere={why || (expert && !expert.has) ? '' : undefined}
        aria-label={expert ? `Layers · ${expert.record.title}` : 'Layers'} aria-description={why}
        title={why ?? (snap.xcDistance && !snap.ridge && snap.xcWindow !== 'hour' ? 'Layers · XC reach (Day peak)' : 'Layers')}
        aria-pressed={expert ? true : undefined} aria-busy={loading === 'layers' || expert && loading === 'key' || undefined}
        onClick={event => { if (expert && event.target instanceof Element && event.target.closest('.sh-key-hit')) onKey(); else onLayers(); }}>
        <Glyph id="field" width={22} height={22} />
        {expert ? <span class="sh-ramp" style={expert.fill ? { '--swatch-bg': expert.fill } : undefined} aria-hidden="true" /> : null}
        {expert ? <i class="sh-key-hit" title="Key" aria-hidden="true" /> : null}
      </button>
    </div>
  );
}
