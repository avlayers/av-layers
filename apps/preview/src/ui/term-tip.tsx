import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { TermEntry, TermKey } from '../content/term-glossary';

type GlossaryMod = typeof import('../content/term-glossary');
let cached: GlossaryMod | null = null;
let loading: Promise<GlossaryMod> | null = null;

/** Loads the glossary chunk once and caches it; keeps glossary copy out of first-forecast JS. */
export function loadGlossary(): Promise<GlossaryMod> {
  return cached ? Promise.resolve(cached) : (loading ??= import('../content/term-glossary').then(mod => (cached = mod)));
}

interface TermTipProps {
  readonly term: TermKey | string;
  /** Visible text or element inside the summary trigger. */
  readonly children: ComponentChildren;
  /** Optional extra class on the `<summary>` trigger (e.g. `tol-badge`, `point-sheared`). */
  readonly class?: string;
  /** Accessible label for the trigger; defaults to `"Explain <label>"`. */
  readonly ariaLabel?: string;
}

/**
 * Tap/click/keyboard disclosure explaining a weather or soaring term in plain language.
 * Uses `<details class="pop">` so `dismiss-stack.ts` handles Escape, outside tap, and sibling closing.
 */
export function TermTip({ term, children, class: cls, ariaLabel }: TermTipProps) {
  const [mod, setMod] = useState<GlossaryMod | null>(() => cached);
  const key = (mod?.LAYER_TERM[term as keyof typeof mod.LAYER_TERM] ?? term) as TermKey;
  const entry: TermEntry | undefined = mod?.TERMS[key];
  const onToggle = (event: Event) => {
    const details = event.currentTarget as HTMLDetailsElement;
    if (!details.open) return;
    const body = details.lastElementChild;
    void loadGlossary().then(loaded => {
      setMod(loaded);
      requestAnimationFrame(() => loaded.clampTipToViewport(body));
    });
  };
  return (
    <details class="pop term-tip" onClick={event => event.stopPropagation()} onToggle={onToggle}>
      <summary class={cls ? `term-tip-trigger ${cls}` : 'term-tip-trigger'} aria-label={ariaLabel ?? `Explain ${entry?.label ?? term}`}>
        {children}
      </summary>
      <div class="pop-body term-tip-body" role="region" aria-label={entry?.label ?? term}>
        {entry ? <><strong>{entry.label}</strong><span>{entry.plain}</span></> : null}
      </div>
    </details>
  );
}
