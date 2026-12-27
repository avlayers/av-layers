/** A full page. shell/focus.ts moves the keyboard focus into it. */
import { useRef } from 'preact/hooks';
import { Loading } from '@av/ui';
import type { FullPage } from '../core/state.ts';
import { PageHead } from '../parts/Head.tsx';
import { nameOfPage, pageView } from '../parts/panes.ts';
import { Safe } from '../parts/Safe.tsx';
import { useScrollBack } from './scroll.ts';

const LoadingPage = () => (
  <>
    <PageHead />
    <Loading label="Loading" />
  </>
);
export function Cover({ id }: { readonly id: FullPage }) {
  const Page = pageView(id) ?? LoadingPage;
  const page = useRef<HTMLDivElement>(null);
  useScrollBack(page);
  return (
    <div
      class="page"
      ref={page}
      data-page={id}
      role="dialog"
      aria-modal="true"
      aria-label={nameOfPage(id)}
      tabIndex={-1}
    >
      <Safe head={<PageHead />}>
        <Page />
      </Safe>
    </div>
  );
}
