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

interface FieldPickerProps {
  readonly build: PinnedBuild;
  readonly options: readonly LayerOption[];
  readonly selected: Field;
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
 * The primary forecast field (Lift, Climb): each button shows its glyph and its colour ramp, and a
 * mouse hover or keyboard focus shows the same card the Layers buttons show.
 */
export function FieldPicker(props: FieldPickerProps) {
  const [hovered, setHovered] = useState<Field | null>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null), dock = useRef<HTMLDivElement | null>(null);
  const cancelLeave = () => { if (leaveTimer.current !== null) clearTimeout(leaveTimer.current); leaveTimer.current = null; };
  const enter = (field: Field) => { cancelLeave(); setHovered(field); props.onPrepare(field); };
  const leave = () => { cancelLeave(); leaveTimer.current = setTimeout(() => { leaveTimer.current = null; setHovered(null); }, 150); };
  useEffect(() => cancelLeave, []);
  useEffect(() => {
    if (hovered === null) return;
    const close = () => { cancelLeave(); setHovered(null); };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    // A touch elsewhere closes it, as the Layers card does.
    const onPointerDown = (event: PointerEvent) => { if (!dock.current?.contains(event.target as Node)) close(); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('pointerdown', onPointerDown, true); };
  }, [hovered]);

  const card = hovered !== null && props.options.some(option => option.id === hovered) ? fieldButton(hovered) : null;
  const on = hovered === props.selected && props.shown;
  return (
    <div class="field-dock" ref={dock} onMouseEnter={cancelLeave} onMouseLeave={leave}>
      <div id="layer-picker" role="group" aria-label="Primary forecast field">
        <span class="dock-group-tag" aria-hidden="true">Field</span>
        {props.options.map(item => {
          const record = fieldButton(item.id), selected = item.id === props.selected;
          const legend = legendModel(props.build, item.id === 'lift' ? liftLayerFor(props.reference) : item.id, props.units, props.theme);
          return (
            <button
              key={item.id} type="button"
              class={selected ? 'layer-button is-selected' : 'layer-button'}
              aria-pressed={selected}
              disabled={props.disabled}
              onPointerEnter={event => { if (event.pointerType !== 'touch') enter(item.id); }}
              onPointerLeave={event => { if (event.pointerType !== 'touch') leave(); }}
              // Keyboard focus only: a tap focuses the button too, and the tap already chose.
              onFocus={event => { if (event.currentTarget.matches(':focus-visible')) enter(item.id); }}
              onBlur={leave}
              onPointerDown={() => props.onPrepare(item.id)}
              onClick={() => props.onSelect(item.id)}
            >
              {record.glyph.length ? (
                <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={1.9} stroke-linecap="round" stroke-linejoin="round" aria-hidden>
                  {record.glyph.map((shape, index) => h(shape.tag, { key: index, ...shape.attrs }))}
                </svg>
              ) : null}
              {item.label}
              <span class="field-ramp" style={{ background: legend ? spectrumGradientCss(legend.stops) : 'transparent' }} aria-hidden="true" />
            </button>
          );
        })}
      </div>
      {card && hovered !== null ? (
        <div class="topbar-hover-card" role="status" aria-live="polite">
          <div class="hover-card-head">
            <span class="hover-card-title">{card.title}</span>
            <span class={on ? 'hover-state-pill is-on' : 'hover-state-pill'}>{on ? 'ON' : 'OFF'}</span>
          </div>
          <p class="hover-card-detail">{card.detail(props.theme)}</p>
        </div>
      ) : null}
    </div>
  );
}
