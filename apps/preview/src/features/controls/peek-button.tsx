import { useRef } from 'preact/hooks';
import { Glyph } from '../../ui/glyphs';

/** Hold to peek at bare terrain while held; a tap or click keeps it until the next. */
export function PeekButton({ peeking, disabled, onPeek }: { peeking: boolean; disabled: boolean; onPeek: (on: boolean) => void }) {
  const down = useRef<{ at: number; was: boolean } | null>(null), handled = useRef(false);
  return (
    <button
      id="peek-toggle" type="button" class="rail-button peek-button glass"
      aria-label={peeking ? 'Restore weather overlays' : 'Peek at bare terrain'} title="Peek at bare terrain (P, or hold Space)"
      aria-pressed={peeking} aria-keyshortcuts="P" disabled={disabled}
      onPointerDown={event => {
        if (disabled || event.button !== 0) return;
        handled.current = true;
        down.current = { at: performance.now(), was: peeking };
        if (!peeking) onPeek(true);
      }}
      onPointerUp={() => {
        const start = down.current;
        down.current = null;
        if (!start) return;
        // Held: back when let go. Tapped: stays, and the next tap ends it.
        if (start.was || performance.now() - start.at >= 190) onPeek(false);
      }}
      onPointerCancel={() => { if (down.current && !down.current.was) onPeek(false); down.current = null; }}
      onClick={() => { if (handled.current) { handled.current = false; return; } onPeek(!peeking); }}
    >
      <Glyph id="peek" width={20} height={20} />
    </button>
  );
}
