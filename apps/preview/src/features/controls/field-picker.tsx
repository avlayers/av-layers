import { h } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { LayerId } from '@av/contracts/layers';
import type { PinnedBuild, UnitSystem } from '@av/client';
import { fieldButton } from '../../layers/channels';
import { liftLayerFor, type AltitudeReference } from '../../layers/registry';
import type { MapTheme } from '../../themes/registry';
import type { LayerOption } from '../forecast/forecast-model';
import { spectrumGradientCss } from './bottom-dock-model';
import { legendModel } from './legend-model';

type Field = 'lift' | LayerId;

/** Short button labels for narrow screens. */
const SHORT_LABELS: Partial<Record<Field, string>> = { 'bl-convergence': 'Conv' };
/** How long a touch inspect card stays up. */
const TOUCH_CARD_MS = 4200;

interface FieldPickerProps {
  readonly build: PinnedBuild;
  readonly options: readonly LayerOption[];
  readonly selected: Field;
  /** The field the pilot chose that this build lacks: shown as an unavailable button, with why. */
  readonly missing: { readonly id: LayerId; readonly label: string; readonly reason: string } | null;
  /** The selected field is on the map: lift layer visible and not peeking. */
  readonly shown: boolean;
  readonly theme: MapTheme;
  readonly units: UnitSystem;
  readonly reference: AltitudeReference;
  readonly disabled: boolean;
  readonly onPrepare: (field: Field) => void;
  readonly onSelect: (field: Field) => void;
}

/**
 * The primary forecast field (Lift, Climb, Convergence): each button shows its glyph and its colour
 * ramp, and a mouse hover, keyboard focus or first touch shows the same card the Layers buttons
 * show; a second touch chooses. Choosing a field also shows it.
 */
export function FieldPicker(props: FieldPickerProps) {
  const [hovered, setHovered] = useState<Field | null>(null);
  const [touched, setTouched] = useState<Field | null>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null), touchTimer = useRef<ReturnType<typeof setTimeout> | null>(null), dock = useRef<HTMLDivElement | null>(null);
  const touchHandled = useRef(false);
  const cancelLeave = () => { if (leaveTimer.current !== null) clearTimeout(leaveTimer.current); leaveTimer.current = null; };
  const cancelTouch = () => { if (touchTimer.current !== null) clearTimeout(touchTimer.current); touchTimer.current = null; };
  const enter = (field: Field) => { cancelLeave(); setHovered(field); props.onPrepare(field); };
  const leave = () => { cancelLeave(); leaveTimer.current = setTimeout(() => { leaveTimer.current = null; setHovered(null); }, 150); };
  const inspect = (field: Field) => { cancelTouch(); setTouched(field); touchTimer.current = setTimeout(() => { touchTimer.current = null; setTouched(null); }, TOUCH_CARD_MS); };
  useEffect(() => () => { cancelLeave(); cancelTouch(); }, []);
  const open = touched ?? hovered;
  useEffect(() => {
    if (open === null) return;
    const close = () => { cancelLeave(); cancelTouch(); setHovered(null); setTouched(null); };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    // A touch elsewhere closes it, as the Layers card does.
    const onPointerDown = (event: PointerEvent) => { if (!dock.current?.contains(event.target as Node)) close(); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('pointerdown', onPointerDown, true); };
  }, [open]);

  const missing = props.missing;
  const buttons: { id: Field; label: string; unavailable: string | null }[] = [
    ...props.options.map(option => ({ id: option.id, label: option.label, unavailable: null })),
    ...missing ? [{ id: missing.id, label: missing.label, unavailable: missing.reason }] : []
  ];
  const active = open !== null ? buttons.find(item => item.id === open) ?? null : null;
  const card = active ? fieldButton(active.id) : null;
  const on = open === props.selected && props.shown;
  return (
    <div class="field-dock" ref={dock} onMouseEnter={cancelLeave} onMouseLeave={leave}>
      <div id="layer-picker" role="group" aria-label="Primary forecast field">
        <span class="dock-group-tag" aria-hidden="true">Field</span>
        {buttons.map(item => {
          const record = fieldButton(item.id), selected = !item.unavailable && item.id === props.selected;
          const legend = item.unavailable ? null : legendModel(props.build, item.id === 'lift' ? liftLayerFor(props.reference) : item.id, props.units, props.theme);
          const short = SHORT_LABELS[item.id];
          return (
            <button
              key={item.id} type="button"
              class={`layer-button${selected ? ' is-selected' : ''}${item.unavailable ? ' is-unavailable' : ''}${touched === item.id ? ' is-inspected' : ''}`}
              aria-pressed={selected}
              aria-disabled={item.unavailable ? 'true' : undefined}
              aria-label={item.unavailable ? `${item.label} (${item.unavailable})` : undefined}
              aria-keyshortcuts={record.shortcut}
              disabled={props.disabled}
              onPointerEnter={event => { if (event.pointerType !== 'touch') enter(item.id); }}
              onPointerLeave={event => { if (event.pointerType !== 'touch') leave(); }}
              // Keyboard focus only: a tap focuses the button too, and the tap already chose.
              onFocus={event => { if (event.currentTarget.matches(':focus-visible')) enter(item.id); }}
              onBlur={leave}
              onPointerDown={event => {
                if (props.disabled) return;
                if (!item.unavailable) props.onPrepare(item.id);
                touchHandled.current = event.pointerType === 'touch';
                // A first touch shows what the field is; a second, on the card's button or this one, chooses it.
                if (touchHandled.current && touched !== item.id) inspect(item.id);
                else if (touchHandled.current) { cancelTouch(); setTouched(null); if (!item.unavailable) props.onSelect(item.id); }
              }}
              onClick={() => {
                if (touchHandled.current) { touchHandled.current = false; return; }
                if (!item.unavailable) props.onSelect(item.id);
              }}
            >
              {record.glyph.length ? (
                <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={1.9} stroke-linecap="round" stroke-linejoin="round" aria-hidden>
                  {record.glyph.map((shape, index) => h(shape.tag, { key: index, ...shape.attrs }))}
                </svg>
              ) : null}
              {short ? <><span class="field-label-long">{item.label}</span><span class="field-label-short" aria-hidden="true">{short}</span></> : item.label}
              <span class="field-ramp" style={{ background: legend ? spectrumGradientCss(legend.stops) : 'transparent' }} aria-hidden="true" />
            </button>
          );
        })}
      </div>
      {card && active ? (
        <div class="topbar-hover-card" role="status" aria-live="polite">
          <div class="hover-card-head">
            <span class="hover-card-title">{card.title}</span>
            <span class={on ? 'hover-state-pill is-on' : 'hover-state-pill'}>{active.unavailable ? 'NOT HERE' : on ? 'ON' : 'OFF'}</span>
            {card.shortcut ? <kbd class="hover-card-kbd">{card.shortcut}</kbd> : null}
          </div>
          <p class="hover-card-detail">{card.detail(props.theme)}</p>
          {active.unavailable ? <p class="hover-card-detail hover-card-blocked">{active.unavailable}.</p> : null}
          {touched === active.id && !active.unavailable && !on ? (
            <button type="button" class="hover-card-action" onClick={() => { cancelTouch(); setTouched(null); props.onSelect(active.id); }}>Show {active.label}</button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
