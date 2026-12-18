import { useEffect, useRef, useState } from 'preact/hooks';
import type { PreviewCommands } from '../app/preview-commands';
import { register } from '../app/dismiss-stack';
import { NO_WIND, referenceOff } from '../features/controls/field-overlays';
import { controlsDisabled } from '../features/forecast/forecast-model';
import { compactWindHeight, WIND_STATUS_LABELS, windLabelledTicks, windStopLabel, windStopsFor, windStopValue, type WindHeight } from '../features/wind/wind-model';
import { WEATHER_CHANNELS } from '../layers/channels';
import { isLiftLayer, liftLayerFor } from '../layers/registry';
import type { PreviewStore } from '../stores/app-store';
import { Glyph } from '../ui/glyphs';

/**
 * AGL or MSL, in the column above the wind switch: the ladder's rungs and the Dry top Field read in it. It names the reference in use
 * and a tap swaps it, so nothing of it lies over the map where a pan starts. Where neither reads a height it is dimmed and a tap says why.
 */
function Reference({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const intent = store.view.intent.value, wind = store.view.wind.value, point = store.view.point.value;
  const ribbonWind = Boolean(point.open && point.windOpen && !point.expanded && !point.failed && !point.outside);
  const off = referenceOff(intent.customLayer, (intent.windVisible && wind.supported) || ribbonWind, typeof intent.windHeight === 'number');
  const reference = off !== null && intent.customLayer === 'surface-lcl-msl' ? 'msl' : intent.reference, next = reference === 'agl' ? 'msl' : 'agl';
  const drawn = store.view.overlay.value.displayed?.layer ?? null;
  const prepareLift = () => { if (!off && drawn !== null && isLiftLayer(drawn)) commands.prepareLayer(liftLayerFor(next)); };
  const label = `${reference.toUpperCase()}, ${reference === 'agl' ? 'above ground level' : 'above mean sea level'}`;
  return (
    <button type="button" class="sh-ref" aria-label={label} aria-disabled={off ? 'true' : undefined} aria-describedby={off ? 'reference-off' : undefined}
      aria-keyshortcuts="A" disabled={controlsDisabled(store.view.forecast.value)} title={off ?? `${label} (A)`}
      onPointerEnter={prepareLift} onPointerDown={prepareLift}
      onClick={() => { if (off) commands.hint(off); else commands.selectReference(next); }}>
      <span aria-hidden="true">{reference.toUpperCase()}</span>{off ? <span id="reference-off" class="sr-only">{off}</span> : null}
    </button>
  );
}

/** A press on the ladder that travels this far is a drag: no click follows it on touch. */
const DRAG_PX = 10;

/**
 * The wind's own control, at the right thumb: TOL (top of lift), the height ladder with the model's stops, SFC (the ground), the
 * reference its heights read in, and the wind switch at its foot. One tap reaches each of the three heights a pilot checks; a drag runs the
 * ladder between. The pill names the height in use; the map's reticle and hover readout give the wind there.
 */
export function WindColumn({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, wind = store.view.wind.value;
  const { windHeight: height, reference, units } = intent, stops = windStopsFor(reference), ticks = windLabelledTicks(reference);
  const disabled = controlsDisabled(forecast), on = intent.windVisible && !intent.peeking && wind.supported && !disabled;
  const track = useRef<HTMLDivElement>(null), root = useRef<HTMLDivElement>(null), pressY = useRef(0), travel = useRef(0);
  // A drag in progress: the track's box as pressed, and the rung last asked for.
  const drag = useRef<{ top: number; height: number; rung: number } | null>(null);
  // What a screen's fold leaves without height takes no focus and no keys.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const parts = [...root.current!.querySelectorAll<HTMLElement>('.sh-wind-end, .sh-wind-more, .sh-wind-track, .sh-ref')];
    const sync = () => { for (const part of parts) part.inert = part.offsetHeight === 0; };
    const observer = new ResizeObserver(sync);
    for (const part of parts) observer.observe(part);
    sync();
    return () => observer.disconnect();
  }, []);
  // Where the screen folds the ladder away, its stub opens it over the map until a height is chosen, a press lands elsewhere (and does nothing else) or Escape.
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const column = root.current!, opener = document.activeElement as HTMLElement | null;
    if (track.current) { track.current.inert = false; track.current.focus({ preventScroll: true }); }
    const off = register(column, () => setOpen(false), true);
    // Folded, the track may be gone: the keyboard returns to what opened it.
    return () => {
      off();
      if (!column.contains(document.activeElement)) return;
      if (opener?.isConnected && column.contains(opener)) { opener.inert = false; opener.focus({ preventScroll: true }); } else (document.activeElement as HTMLElement).blur();
    };
  }, [open]);
  const status = on ? WIND_STATUS_LABELS[wind.status] : '', failing = status && wind.status !== 'loading' ? status : '';
  const set = (next: WindHeight, live = false) => {
    if (!wind.supported) { commands.hint(NO_WIND); return; }
    // The height already chosen, hatched: a tap says why nothing draws.
    if (failing && next === height) { commands.hint(failing); return; }
    if (next !== height || !on) { const state = { style: intent.windStyle, visible: true, paused: intent.windPaused, height: next }; if (live) commands.setWind(state, true); else commands.setWind(state); }
    commands.showReticle?.();
  };
  /** The drag is over: the height it reached is saved and goes in the URL. */
  const commit = () => {
    if (!drag.current) return;
    drag.current = null;
    const now = store.view.intent.value;
    if (now.windVisible) commands.setWind({ style: now.windStyle, visible: true, paused: now.windPaused, height: now.windHeight });
  };
  // The ladder's rungs are evenly spaced: the low stops pilots use most get the room.
  const at = (index: number) => stops.length > 1 ? index / (stops.length - 1) : 0;
  const index = typeof height === 'number' ? Math.max(0, stops.findLastIndex(stop => stop <= height)) : -1;
  const fromPointer = (event: PointerEvent) => {
    const box = drag.current;
    if (!box) return;
    // The rungs sit 8 px inside the track's ends (shell.css).
    const share = 1 - (event.clientY - box.top - 8) / Math.max(1, box.height - 16), rung = Math.max(0, Math.min(stops.length - 1, Math.round(share * (stops.length - 1))));
    if (rung === box.rung) return;
    box.rung = rung;
    set(stops[rung]!, true);
  };
  const ladder: readonly WindHeight[] = ['surface', ...stops, 'lift'];
  // A height from a link that is no stop of this ladder reads as the nearest rung below it.
  const place = Math.max(0, ladder.indexOf(height) >= 0 ? ladder.indexOf(height) : index + 1);
  const step = (by: number) => { const next = ladder[Math.max(0, Math.min(ladder.length - 1, place + by))]; if (next !== undefined && next !== height) set(next); };
  const unit = units === 'imperial' ? 'ft' : 'm', refLabel = reference.toUpperCase();
  // A rung's label is at most four characters (`13k`, not `13.1k`); the pill gives the exact height.
  const tick = (stop: number) => { const value = windStopValue(stop, units); return value >= 10_000 ? `${Math.round(value / 1000)}k` : compactWindHeight(stop, units); };
  const name = height === 'surface' ? 'Surface' : height === 'lift' ? 'Top of lift' : `${windStopLabel(height, units)} ${unit} ${refLabel}`;
  const channel = WEATHER_CHANNELS.wind;
  return (
    <div ref={root} class="sh-wind" role="group" aria-label="Wind" data-off={on ? undefined : ''} data-open={open ? '' : undefined} data-status={wind.status}
      onLostPointerCapture={commit}>
      {/* The ends name themselves; a rung between them reads on the pill beside it. */}
      <output class="sh-wind-pill" hidden={typeof height !== 'number'} style={{ '--at': index >= 0 ? at(index) : 0 }} data-status={status ? wind.status : undefined}
        onClick={() => { if (failing) commands.hint(failing); }}
        title={status || `Wind height: ${name}`} aria-label={`Wind height: ${name}${status ? `, ${status}` : ''}`}>
        {typeof height === 'number' ? <><b>{windStopLabel(height, units)}</b><span>{unit} {refLabel}</span></> : null}
      </output>
      <div class="sh-wind-col">
        <button type="button" class="sh-wind-end" aria-pressed={height === 'lift'} aria-label="Wind at top of lift" title="Top of lift" disabled={disabled} onClick={() => { set('lift'); setOpen(false); }}><span>TOL</span></button>
        <button type="button" class="sh-wind-more" aria-label="Wind heights" title="Wind heights" aria-expanded={open} disabled={disabled}
          // With the ladder in view the stub has no height: a key press on it opens nothing.
          onClick={event => { if (event.currentTarget.offsetHeight) setOpen(true); }} />
        <div ref={track} class="sh-wind-track" role="slider" tabIndex={disabled ? -1 : 0} aria-orientation="vertical" aria-label="Wind height"
          aria-valuemin={0} aria-valuemax={ladder.length - 1} aria-valuenow={place} aria-valuetext={name} aria-disabled={disabled || !wind.supported || undefined}
          onPointerDown={event => {
            if (disabled || event.button !== 0) return;
            pressY.current = event.clientY; travel.current = 0;
            // A press the browser will not capture is still a tap on its rung.
            let held = true;
            try { event.currentTarget.setPointerCapture(event.pointerId); } catch { held = false; }
            const box = event.currentTarget.getBoundingClientRect();
            drag.current = { top: box.top, height: box.height, rung: -1 };
            fromPointer(event);
            // No capture, no release to wait for: the rung is chosen now.
            if (!held) commit();
          }}
          onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) { travel.current = Math.max(travel.current, Math.abs(event.clientY - pressY.current)); fromPointer(event); } }}
          onPointerCancel={() => { commit(); setOpen(false); }}
          // A pressed rung keeps no focus: the arrow keys go on stepping the hour, and the single keys work.
          // The open ladder folds once the press is over: on a tap's click, so that click does not land on what moves under the finger, and on a drag's release, which has no click.
          onPointerUp={event => { if (event.button !== 0) return; commit(); if (event.pointerType === 'mouse') event.currentTarget.blur(); if (Math.max(travel.current, Math.abs(event.clientY - pressY.current)) > DRAG_PX) setOpen(false); }}
          onClick={() => setOpen(false)}
          onKeyDown={event => {
            const by = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? -1 : event.key === 'End' ? ladder.length : event.key === 'Home' ? -ladder.length : 0;
            if (!by || disabled) return;
            event.preventDefault(); event.stopPropagation(); step(by);
          }}>
          <i class="sh-wind-rail" aria-hidden="true" />
          {stops.map((stop, rung) => (
            <i key={stop} class="sh-wind-rung" data-major={ticks.includes(rung) ? '' : undefined} style={{ '--at': at(rung) }} aria-hidden="true">
              {ticks.includes(rung) ? <span>{tick(stop)}</span> : null}
            </i>
          ))}
          {index >= 0 ? <i class="sh-wind-thumb" style={{ '--at': at(index) }} aria-hidden="true" /> : null}
        </div>
        <button type="button" class="sh-wind-end" aria-pressed={height === 'surface'} aria-label="Wind at the surface" title="Surface" disabled={disabled} onClick={() => { set('surface'); setOpen(false); }}><span>SFC</span></button>
        <Reference store={store} commands={commands} />
        <button id={channel.id} type="button" class="sh-wind-switch" aria-pressed={on} aria-busy={on && wind.status === 'loading' || undefined}
          data-status={failing ? wind.status : undefined}
          aria-disabled={wind.supported ? undefined : 'true'} aria-label={`${channel.title}${wind.supported ? '' : `: ${NO_WIND}`}`}
          title={!wind.supported ? NO_WIND : status || `${channel.title} (${channel.shortcut})`} aria-keyshortcuts={channel.shortcut} disabled={disabled}
          onPointerEnter={event => { if (event.pointerType !== 'touch' && !intent.windVisible) commands.prepareWeatherChannel('wind'); }}
          onClick={() => { if (!wind.supported) commands.hint(NO_WIND); else commands.toggleWeatherLayer('wind'); }}>
          <Glyph id={channel.styleGlyphs?.[intent.windStyle] ?? channel.glyph} width={20} height={20} />
        </button>
      </div>
      <span class="sr-only" role="status">{status}</span>
    </div>
  );
}
