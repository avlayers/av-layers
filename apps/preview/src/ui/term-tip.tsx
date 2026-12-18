import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { LayerTermId, TermEntry, TermKey } from '../content/term-glossary';

type GlossaryMod = typeof import('../content/term-glossary');
let cached: GlossaryMod | null = null;
let loading: Promise<GlossaryMod> | null = null;

/** Loads the glossary chunk once and caches it; clears on failure so offline/transient errors can retry. */
export function loadGlossary(): Promise<GlossaryMod> {
  if (cached) return Promise.resolve(cached);
  return loading ??= import('../content/term-glossary')
    .then(mod => (cached = mod))
    .catch(err => { loading = null; throw err; });
}

interface TermTipProps {
  readonly term: TermKey | LayerTermId;
  /** Visible text or element inside the summary trigger. */
  readonly children: ComponentChildren;
  /** Optional extra class on the `<summary>` trigger (e.g. `tol-badge`, `point-sheared`). */
  readonly class?: string;
  /** Optional accessible label override for non-text triggers (defaults to natural visible text). */
  readonly ariaLabel?: string;
}

/**
 * Tap/click/keyboard disclosure explaining a weather or soaring term in plain language.
 * Uses `<details class="pop">` so `dismiss-stack.ts` handles Escape, outside tap, and sibling closing.
 */
export function TermTip({ term, children, class: cls, ariaLabel }: TermTipProps) {
  const [mod, setMod] = useState<GlossaryMod | null>(() => cached);
  const [failed, setFailed] = useState(false);
  const key = (mod && term in mod.LAYER_TERM ? mod.LAYER_TERM[term as LayerTermId] : term) as TermKey;
  const entry: TermEntry | undefined = mod?.TERMS[key];
  const onToggle = (event: Event) => {
    const details = event.currentTarget as HTMLDetailsElement;
    if (!details.open) return;
    const trigger = details.firstElementChild, body = details.lastElementChild;
    void loadGlossary().then(loaded => {
      if (!details.open || !details.isConnected) return;
      setFailed(false);
      setMod(loaded);
      requestAnimationFrame(() => { if (details.open && details.isConnected) loaded.positionTip(trigger, body); });
    }, () => {
      if (details.open && details.isConnected) setFailed(true);
    });
  };
  return (
    <details class="pop term-tip" onClick={event => event.stopPropagation()} onToggle={onToggle}>
      <summary class={cls ? `term-tip-trigger ${cls}` : 'term-tip-trigger'} aria-label={ariaLabel}>
        {children}
      </summary>
      <div class="pop-body term-tip-body" role="region" aria-label={entry?.label ?? 'Term explanation'}>
        {entry ? <><strong>{entry.label}</strong><span>{entry.plain}</span></> : failed ? <span>Unavailable offline</span> : null}
      </div>
    </details>
  );
}
