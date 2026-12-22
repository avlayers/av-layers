import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { LayerTermId, TermEntry, TermKey } from '../content/term-glossary';

interface GlossaryMod {
  readonly TERMS: typeof import('../content/term-glossary').TERMS;
  readonly LAYER_TERM: typeof import('../content/term-glossary').LAYER_TERM;
  readonly HelpTerms: typeof import('../content/term-glossary').HelpTerms;
}
let cached: GlossaryMod | null = null;
let loading: Promise<GlossaryMod> | null = null;

/** Loads the glossary chunk once and caches it; clears on failure so offline/transient errors can retry. */
export function loadGlossary(): Promise<GlossaryMod> {
  if (cached) return Promise.resolve(cached);
  return loading ??= import('../content/term-glossary')
    .then(({ TERMS, LAYER_TERM, HelpTerms }) => (cached = { TERMS, LAYER_TERM, HelpTerms }))
    .catch(err => { loading = null; throw err; });
}

/** Positions a popover relative to its containing block (handles `transform`/`backdrop-filter` ancestors) and flips above when near the bottom edge. */
export function positionTip(trigger: Element | null, body: Element | null, preferAbove = false): void {
  if (!(trigger instanceof HTMLElement) || !(body instanceof HTMLElement)) return;
  body.style.setProperty('--tip-x', '0px');
  body.style.setProperty('--tip-y', '0px');
  const o = body.getBoundingClientRect(), r = trigger.getBoundingClientRect();
  if (!r.width && !r.height) return;
  const pad = 8, vw = window.innerWidth, vh = window.innerHeight;
  const clip = body.closest('.glide-panel')?.getBoundingClientRect();
  const minX = clip ? clip.left + pad : pad, maxX = (clip ? clip.right : vw) - o.width - pad;
  const minY = clip ? clip.top + pad : pad, maxY = (clip ? clip.bottom : vh) - pad;
  const x = Math.max(minX, Math.min(maxX, r.left));
  const below = r.bottom + 4;
  const above = r.top - 4 - o.height;
  const y = (preferAbove && above >= minY) || below + o.height > maxY ? Math.max(minY, above) : below;
  body.style.setProperty('--tip-x', `${Math.round(x - o.left)}px`);
  body.style.setProperty('--tip-y', `${Math.round(y - o.top)}px`);
}

interface TipGlossary {
  readonly TERMS: Partial<Record<TermKey, TermEntry>>;
  readonly LAYER_TERM?: GlossaryMod['LAYER_TERM'];
}

const loadTips = import.meta.env.LAUNCHES ? () => import('../content/launch-terms') : loadGlossary;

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
  const [mod, setMod] = useState<TipGlossary | null>(() => cached);
  const [failed, setFailed] = useState(false);
  const key = (mod?.LAYER_TERM && term in mod.LAYER_TERM ? mod.LAYER_TERM[term as LayerTermId] : term) as TermKey;
  const entry: TermEntry | undefined = mod?.TERMS[key];
  const label = entry?.label ?? ariaLabel;
  const onToggle = (event: Event) => {
    const details = event.currentTarget as HTMLDetailsElement;
    if (!details.open) return;
    const trigger = details.firstElementChild, body = details.lastElementChild;
    const onScroll = (scrollEvent: Event) => {
      if (scrollEvent.target instanceof Node && body?.contains(scrollEvent.target)) return;
      details.open = false;
      window.removeEventListener('scroll', onScroll, true);
    };
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    details.addEventListener('toggle', () => { if (!details.open) window.removeEventListener('scroll', onScroll, true); }, { once: true });
    const place = () => requestAnimationFrame(() => { if (details.open && details.isConnected) positionTip(trigger, body); });
    if (!entry && label) positionTip(trigger, body);
    void loadTips().then(loaded => {
      if (!details.open || !details.isConnected) return;
      setFailed(false);
      setMod(loaded);
      place();
    }, () => {
      if (!details.open || !details.isConnected) return;
      setFailed(true);
      place();
    });
  };
  return (
    <details class="pop term-tip" onClick={event => event.stopPropagation()} onToggle={onToggle}>
      <summary class={cls ? `term-tip-trigger ${cls}` : 'term-tip-trigger'} aria-label={ariaLabel} title={ariaLabel}>
        {children}
      </summary>
      <div class="pop-body term-tip-body" role="region" aria-label={label ?? 'Term explanation'}>
        {label && <strong>{label}</strong>}
        {entry ? <span>{entry.plain}</span> : failed ? <span>Unavailable offline</span> : null}
      </div>
    </details>
  );
}
