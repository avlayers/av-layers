import { useCallback, useLayoutEffect, useRef } from 'preact/hooks';
import { Glyph } from '../../ui/glyphs';

/** Hold to peek at bare terrain while held; a tap or click keeps it until the next. */
export function PeekButton({ peeking, disabled, onPeek }: { peeking: boolean; disabled: boolean; onPeek: (on: boolean) => void }) {
  const down = useRef<{ id: number; at: number; was: boolean } | null>(null);
  const click = useRef<number | null>(null);
  const cancel = useCallback((id?: number) => {
    const start = down.current;
    if (!start || (id !== undefined && start.id !== id)) return;
    down.current = null;
    if (!start.was) onPeek(false);
  }, [onPeek]);
  useLayoutEffect(() => {
    const blur = () => cancel();
    window.addEventListener('blur', blur);
    return () => window.removeEventListener('blur', blur);
  }, [cancel]);
  return (
    <button
      id="peek-toggle" type="button" class="rail-button peek-button glass"
      aria-label={peeking ? 'Restore weather overlays' : 'Peek at bare terrain'} title="Peek at bare terrain (P, or hold Space)"
      aria-pressed={peeking} aria-keyshortcuts="P" disabled={disabled}
      onPointerDown={event => {
        if (disabled || event.button !== 0 || down.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        click.current = null;
        down.current = { id: event.pointerId, at: performance.now(), was: peeking };
        if (!peeking) onPeek(true);
      }}
      onPointerUp={event => {
        const start = down.current;
        if (!start || event.pointerId !== start.id) return;
        down.current = null;
        click.current = start.id;
        // Held: back when let go. Tapped: stays, and the next tap ends it.
        if (start.was || performance.now() - start.at >= 190) onPeek(false);
      }}
      onPointerCancel={event => cancel(event.pointerId)}
      onLostPointerCapture={event => cancel(event.pointerId)}
      onClick={event => {
        const id = click.current;
        click.current = null;
        // A keyboard or assistive click has no pointer gesture to suppress.
        if (event.detail && id !== null && (!('pointerId' in event) || event.pointerId === id)) return;
        onPeek(!peeking);
      }}
    >
      <Glyph id="peek" width={20} height={20} />
    </button>
  );
}
