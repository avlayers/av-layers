/** A page over everything. While it is open keys and screen readers stay in it; then the focus goes back to where it came from. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Loading } from '@av/ui';
import type { FullPage } from '../core/state.ts';
import { PageHead } from '../parts/Head.tsx';
import { pageView } from '../parts/panes.ts';

/** Keeps everything beside an element out of reach. Returns the way back. */
function holdFocus(page: HTMLElement): () => void {
  const before = document.activeElement;
  const beside = [...page.parentElement!.children].filter(
    (el): el is HTMLElement => el instanceof HTMLElement && el !== page && !el.matches('.page-veil')
  );
  for (const el of beside) el.inert = true;
  page.focus({ preventScroll: true });
  return () => {
    for (const el of beside) el.inert = false;
    if (before instanceof HTMLElement) before.focus({ preventScroll: true });
  };
}
const Coming = () => (
  <>
    <PageHead />
    <Loading label="Loading" />
  </>
);
export function Cover({ name }: { readonly name: FullPage }) {
  const ref = useRef<HTMLDivElement>(null);
  const Page = pageView(name) ?? Coming;
  useLayoutEffect(() => holdFocus(ref.current!), []);
  return (
    <div class="page" ref={ref} data-page={name} role="dialog" aria-modal="true" tabIndex={-1}>
      <Page />
    </div>
  );
}
