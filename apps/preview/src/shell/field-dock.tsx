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
import { xcGradient, xcStatusFor, type XcFailureState } from '../features/xc/xc-status';
import { effectiveMapTheme } from '../features/map/basemap';
import { fieldButton, WEATHER_CHANNELS } from '../layers/channels';
import { liftLayerFor } from '../layers/registry';
import type { PreviewIntent, PreviewStore } from '../stores/app-store';
import { useSelect } from '../stores/use-select';
import { Glyph } from '../ui/glyphs';
import { LONG_PRESS_MS } from './gesture-tokens';

type Choice = Field | 'ridge' | 'xc-distance';
/** A press this long on a Field names it instead of choosing it. */
const PRESS_MS = LONG_PRESS_MS;

type RampSnap = Pick<PreviewIntent, 'model' | 'reference' | 'terrainWave' | 'units' | 'theme'> & Pick<PreviewStore['view']['forecast']['value'], 'build' | 'layers'>;
type ChoiceSnap = RampSnap & Pick<PreviewIntent, 'ridge' | 'xcDistance' | 'requestedLayer'> & { readonly ridgeFar?: boolean; readonly ridgeFailed?: boolean; readonly xcFailed?: XcFailureState };

/** A Field's colour ramp as a CSS gradient, or null where the model in view lacks the Field. Convergence draws as its Terrain and wave switch says, where the build has that layer. */
function fieldRampFor(snap: RampSnap, field: 'lift' | LayerId): string | null {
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

function fieldChoiceFor(snap: ChoiceSnap, commands: PreviewCommands, field: Choice, missing: string) {
  const record = fieldButton(field);
  const selected = field === (snap.ridge ? 'ridge' : snap.xcDistance ? 'xc-distance' : fieldOf(snap.requestedLayer ?? null));
  const status = field === 'ridge' ? ridgeStatusFor(snap.ridge, snap.ridgeFar, snap.ridgeFailed)
    : field === 'xc-distance' ? xcStatusFor(Boolean(snap.xcDistance), snap.xcFailed) : null;
  const fatalXc = snap.xcFailed === 'not-ready' || snap.xcFailed === 'failed' || snap.xcFailed === 'offline';
  const autoVisibility = field === 'visibility' && snap.model === AUTO_MODEL_ID && !fixture;
  const has = field === 'ridge' ? !status
    : field === 'xc-distance' ? Boolean(snap.build) && !fixture && !fatalXc
    : autoVisibility || snap.layers.some(option => option.id === field);
  const fill = field === 'ridge' ? climbGradient : field === 'xc-distance' ? xcGradient : fieldRampFor(snap, field);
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

/** Both pickers select Ridge independently of the scalar Field retained underneath it. */
export function fieldChoice(store: PreviewStore, commands: PreviewCommands, field: Choice, missing: string) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, notices = store.view.notices.value;
  return fieldChoiceFor({
    model: intent.model, reference: intent.reference, terrainWave: intent.terrainWave, units: intent.units, theme: effectiveMapTheme(intent.theme, intent.satelliteActive),
    ridge: intent.ridge, xcDistance: intent.xcDistance, requestedLayer: intent.requestedLayer, build: forecast.build, layers: forecast.layers,
    ridgeFar: notices.ridgeFar, ridgeFailed: notices.ridgeFailed, xcFailed: notices.xcFailed
  }, commands, field, missing);
}

/** The chosen Field's ramp along the Clock's top edge, low to high; faint while the Field is hidden or draws nothing in view. */
export function ClockRamp({ store }: { store: PreviewStore }) {
  const snap = useSelect(() => {
    const intent = store.view.intent.value, forecast = store.view.forecast.value, notices = store.view.notices.value;
    const cloudNote = store.view.overlay.value.displayed?.layer === 'surface-lcl-msl' && intent.liftVisible ? notices.cloudNote : '';
    const xcMuted = Boolean(intent.xcDistance) && (Boolean(xcStatusFor(true, notices.xcFailed)) || (intent.xcWindow !== 'hour' && xcSolarNight(forecast)));
    return {
      model: intent.model, reference: intent.reference, terrainWave: intent.terrainWave, units: intent.units, theme: effectiveMapTheme(intent.theme, intent.satelliteActive),
      ridge: intent.ridge, xcDistance: intent.xcDistance, requestedLayer: intent.requestedLayer, liftVisible: intent.liftVisible, peeking: intent.peeking,
      build: forecast.build, layers: forecast.layers,
      ridgeFar: notices.ridgeFar, ridgeFailed: notices.ridgeFailed, xcMuted, cloudNote
    };
  });
  const fill = snap.ridge ? climbGradient : snap.xcDistance ? xcGradient : fieldRampFor(snap, snap.requestedLayer ?? 'lift');
  return <i class="sh-clock-ramp" data-muted={snap.liftVisible && !snap.peeking && !(snap.ridge ? ridgeStatusFor(snap.ridge, snap.ridgeFar, snap.ridgeFailed) : snap.xcDistance ? snap.xcMuted : snap.cloudNote) ? undefined : ''} style={fill ? { '--swatch-bg': fill } : undefined} aria-hidden="true" />;
}

/**
 * The Field dock, in thumb reach above the Clock: the four Fields (one draws at a time), Clouds, Rain and Layers.
 * A Field or overlay the model in view lacks is dimmed, and hatched once chosen. The chosen Field's button opens its key;
 * Clouds and Precip toggle on any tap but one on an active overlay's caret corner, which opens its key.
 */
export function FieldDock({ store, commands, loading = null, onLayers, onKey }: { store: PreviewStore; commands: PreviewCommands; loading?: 'layers' | 'key' | 'clouds' | 'rain' | null; onLayers: () => void; onKey: (overlay?: 'clouds' | 'rain') => void }) {
  const snap = useSelect(() => {
    const intent = store.view.intent.value, forecast = store.view.forecast.value, notices = store.view.notices.value;
    const cloudNote = store.view.overlay.value.displayed?.layer === 'surface-lcl-msl' && intent.liftVisible ? notices.cloudNote : '';
    return {
      build: forecast.build, layers: forecast.layers, expired: forecast.expired, mapFailed: forecast.mapFailed,
      pendingModel: forecast.pendingModel, resolving: forecast.resolving,
      model: intent.model, reference: intent.reference, requestedLayer: intent.requestedLayer, customLayer: intent.customLayer,
      units: intent.units, theme: effectiveMapTheme(intent.theme, intent.satelliteActive), liftVisible: intent.liftVisible, ridge: intent.ridge, xcDistance: intent.xcDistance, xcWindow: intent.xcWindow,
      cloudsVisible: intent.cloudsVisible, rainVisible: intent.rainVisible, terrainWave: intent.terrainWave, peeking: intent.peeking,
      skyClouds: notices.skyStatus.clouds, skyRain: notices.skyStatus.rain, cloudNote,
      ridgeFar: notices.ridgeFar, ridgeFailed: notices.ridgeFailed, xcFailed: notices.xcFailed
    };
  });
  const notes = fieldNotes(snap, snap.build, fixture, snap.resolving), disabled = controlsDisabled(snap);
  const shown: Choice | null = snap.ridge ? null : snap.xcDistance ? 'xc-distance' : fieldOf(snap.requestedLayer ?? null);
  const expert = shown && !ROW_FIELDS.some(field => field === shown) ? fieldChoiceFor(snap, commands, shown, notes.field) : null;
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
          const { has, selected, record, fill, note, prepare, choose } = fieldChoiceFor(snap, commands, field, notes.field);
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
        onClick={event => { if (expert && (event.target as Element).closest('.sh-key-hit')) onKey(); else onLayers(); }}>
        <Glyph id="field" width={22} height={22} />
        {expert ? <span class="sh-ramp" style={expert.fill ? { '--swatch-bg': expert.fill } : undefined} aria-hidden="true" /> : null}
        {expert ? <i class="sh-key-hit" title="Key" aria-hidden="true" /> : null}
      </button>
    </div>
  );
}
