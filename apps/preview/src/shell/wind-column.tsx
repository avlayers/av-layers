import { useEffect, useRef, useState } from 'preact/hooks';
import type { PreviewCommands } from '../app/preview-commands';
import { register } from '../app/dismiss-stack';
import { NO_WIND, referenceOff } from '../features/controls/field-overlays';
import { controlsDisabled } from '../features/forecast/forecast-model';
import { compactWindHeight, isMslStopBelowGround, lowestAboveGroundMslStop, WIND_STATUS_LABELS, windLabelledTicks, windStopLabel, windStopsFor, windStopValue, type WindHeight } from '../features/wind/wind-model';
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
 * reference its heights read in, and the wind switch at its foot. One tap reaches each of the three heights a pilot checks; one drag runs
 * the whole ladder, ends included. The pill names the height in use; the map's reticle and hover readout give the wind there.
 */
export function WindColumn({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const intent = store.view.intent.value, forecast = store.view.forecast.value, wind = store.view.wind.value;
  const { windHeight: height, reference, units } = intent, stops = windStopsFor(reference), ticks = windLabelledTicks(reference);
  const disabled = controlsDisabled(forecast), on = intent.windVisible && !intent.peeking && wind.supported && !disabled;
  const track = useRef<HTMLDivElement>(null), root = useRef<HTMLDivElement>(null);
  // A press on the slide (TOL, the ladder, SFC): its pointer, where it began and how far it went, the track's box as pressed, whether it
  // is still a press on an end (a tap until it travels), the height last asked for, and whether it changed the height.
  const press = useRef<{ id: number; y: number; travel: number; top: number; height: number; end: Element | null; at?: WindHeight; changed?: boolean } | null>(null);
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
    if (next !== height || !on) {
      const state = { style: intent.windStyle, visible: true, paused: intent.windPaused, height: next };
      if (live) { commands.setWind(state, true); if (press.current) press.current.changed = true; } else commands.setWind(state);
    }
    commands.showReticle?.();
  };
  /** The press is over: a height it changed is saved and goes in the URL. */
  const commit = () => {
    const held = press.current;
    press.current = null;
    if (!held?.changed) return;
    const now = store.view.intent.value;
    if (now.windVisible) commands.setWind({ style: now.windStyle, visible: true, paused: now.windPaused, height: now.windHeight });
  };
  // The ladder's rungs are evenly spaced: the low stops pilots use most get the room.
  const groundM = reference === 'msl' ? wind.groundM ?? null : null;
  const isBelow = (stop: number) => reference === 'msl' && isMslStopBelowGround(stop, groundM);
  const navigable = (item: WindHeight) => typeof item !== 'number' || !isBelow(item);
  const at = (index: number) => stops.length > 1 ? index / (stops.length - 1) : 0;
  const index = typeof height === 'number' ? Math.max(0, stops.findLastIndex(stop => stop <= height)) : -1;
  /** The height under the pointer: a rung, or past half a rung beyond the outer ones (over TOL or SFC), that end. */
  const fromPointer = (y: number) => {
    const held = press.current;
    if (!held) return;
    // The rungs sit 8 px inside the track's ends (shell.css).
    const span = held.height - 16, pitch = span / (stops.length - 1), up = held.top + held.height - 8 - y;
    let next: WindHeight = up >= span + pitch / 2 ? 'lift' : up < -pitch / 2 ? 'surface' : stops[Math.round(up / pitch)]!;
    if (typeof next === 'number' && isBelow(next)) next = lowestAboveGroundMslStop(groundM) ?? 'lift';
    if (next === held.at) return;
    held.at = next;
    set(next, true);
  };
  const ladder: readonly WindHeight[] = ['surface', ...stops, 'lift'];
  // A height from a link that is no stop of this ladder reads as the nearest rung below it.
  const place = Math.max(0, ladder.indexOf(height) >= 0 ? ladder.indexOf(height) : index + 1);
  const step = (by: number) => {
    if (Math.abs(by) > 1) {
      const target = by > 0 ? ladder.findLast(navigable) : ladder.find(navigable);
      if (target !== undefined && target !== height) set(target);
      return;
    }
    for (let i = place + by; i >= 0 && i < ladder.length; i += by) {
      const candidate = ladder[i]!;
      if (!navigable(candidate)) continue;
      if (candidate !== height) set(candidate);
      return;
    }
  };
  const unit = units === 'imperial' ? 'ft' : 'm', refLabel = reference.toUpperCase();
  // A rung's label is at most four characters (`13k`, not `13.1k`); the pill gives the exact height.
  const tick = (stop: number) => { const value = windStopValue(stop, units); return value >= 10_000 ? `${Math.round(value / 1000)}k` : compactWindHeight(stop, units); };
  const name = height === 'surface' ? 'Surface' : height === 'lift' ? 'Top of lift' : `${windStopLabel(height, units)} ${unit} ${refLabel}`;
  const lowestAbove = reference === 'msl' && groundM != null && Number.isFinite(groundM) ? lowestAboveGroundMslStop(groundM) : undefined;
  const hasBelow = reference === 'msl' && groundM != null && Number.isFinite(groundM) && stops.some(isBelow);
  const undergroundNote = !hasBelow ? undefined : lowestAbove === undefined ? 'all stops below terrain' : `${windStopLabel(lowestAbove, units)} ${unit} and above`;
  const channel = WEATHER_CHANNELS.wind;
  return (
    <div ref={root} class="sh-wind" role="group" aria-label="Wind" data-off={on ? undefined : ''} data-open={open ? '' : undefined} data-status={wind.status}
>
      {/* The ends name themselves; a rung between them reads on the pill beside it. */}
      <output class="sh-wind-pill" hidden={typeof height !== 'number'} style={{ '--at': index >= 0 ? at(index) : 0 }} data-status={status ? wind.status : undefined}
        onClick={() => { if (failing) commands.hint(failing); }}
        title={status || `Wind height: ${name}`} aria-label={`Wind height: ${name}${status ? `, ${status}` : ''}`}>
        {typeof height === 'number' ? <><b>{windStopLabel(height, units)}</b><span>{unit} {refLabel}</span></> : null}
      </output>
      <div class="sh-wind-col">
        {/* TOL, the ladder and SFC are one slide: a press on the ladder picks its rung, a drag runs on into either end, and a tap on an end picks it. */}
        <div class="sh-wind-slide"
          onPointerDown={event => {
            const box = track.current!.getBoundingClientRect(), end = (event.target as Element).closest('.sh-wind-end');
            // Folded, the ends and the stub are plain buttons.
            if (disabled || event.button !== 0 || !box.height) return;
            press.current = { id: event.pointerId, y: event.clientY, travel: 0, top: box.top, height: box.height, end };
            // A press on an end is its button's click unless it travels; a press on the ladder picks its rung now.
            if (end) return;
            // No focus for a pressed rung: the arrow keys go on stepping the hour, and the single keys work.
            event.preventDefault();
            fromPointer(event.clientY);
            // A press the browser will not capture has no release to wait for.
            try { event.currentTarget.setPointerCapture(event.pointerId); } catch { commit(); }
          }}
          onPointerMove={event => {
            const held = press.current;
            if (held?.id !== event.pointerId) return;
            // A mouse let go off the slide leaves no press behind to follow the hover.
            if (!(event.buttons & 1)) { press.current = null; return; }
            held.travel = Math.max(held.travel, Math.abs(event.clientY - held.y));
            if (held.end) {
              if (held.travel <= DRAG_PX) return;
              held.end = null;
              // The end's button holds a touch until now: the slide takes it (the pointer is down, so it can), and that button's loss is no release.
              event.currentTarget.setPointerCapture(event.pointerId);
            }
            fromPointer(event.clientY);
          }}
          onPointerCancel={() => { commit(); setOpen(false); }}
          onLostPointerCapture={event => { if (event.target === event.currentTarget) commit(); }}
          // The open ladder folds once the press is over: on a tap's click, so that click does not land on what moves under the finger, and on a drag's release, which has no click.
          onPointerUp={() => {
            const held = press.current;
            if (!held) return;
            commit();
            if (held.travel > DRAG_PX) setOpen(false);
          }}
          // A mouse's click lands on the slide that held it; the stub's opens.
          onClick={event => { if (!(event.target as Element).closest('.sh-wind-more')) setOpen(false); }}>
          <button type="button" class="sh-wind-end" aria-pressed={height === 'lift'} aria-label="Wind at top of lift" title="Top of lift" disabled={disabled} onClick={() => set('lift')}><span>TOL</span></button>
          <button type="button" class="sh-wind-more" aria-label="Wind heights" title="Wind heights" aria-expanded={open} disabled={disabled}
            // With the ladder in view the stub has no height: a key press on it opens nothing.
            onClick={event => { if (event.currentTarget.offsetHeight) setOpen(true); }} />
          <div ref={track} class="sh-wind-track" role="slider" tabIndex={disabled ? -1 : 0} aria-orientation="vertical" aria-label="Wind height"
            aria-valuemin={0} aria-valuemax={ladder.length - 1} aria-valuenow={place} aria-valuetext={name}
            aria-description={undergroundNote} aria-disabled={disabled || !wind.supported || undefined}
            onKeyDown={event => {
              const by = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? -1 : event.key === 'End' ? ladder.length : event.key === 'Home' ? -ladder.length : 0;
              if (!by || disabled) return;
              event.preventDefault(); event.stopPropagation(); step(by);
            }}>
            <i class="sh-wind-rail" aria-hidden="true" />
            {stops.map((stop, rung) => {
              const below = isBelow(stop);
              return (
                <i key={stop} class="sh-wind-rung" data-major={ticks.includes(rung) ? '' : undefined} data-below={below ? '' : undefined}
                  title={below ? 'Below terrain' : undefined} style={{ '--at': at(rung) }} aria-hidden="true">
                  {ticks.includes(rung) ? <span>{tick(stop)}</span> : null}
                </i>
              );
            })}
            {index >= 0 ? <i class="sh-wind-thumb" style={{ '--at': at(index) }} aria-hidden="true" /> : null}
          </div>
          <button type="button" class="sh-wind-end" aria-pressed={height === 'surface'} aria-label="Wind at the surface" title="Surface" disabled={disabled} onClick={() => set('surface')}><span>SFC</span></button>
        </div>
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
