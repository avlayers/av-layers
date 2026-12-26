/** A full page. shell/focus.ts moves the keyboard focus into it. */
import { Loading } from '@av/ui';
import type { FullPage } from '../core/state.ts';
import { PageHead } from '../parts/Head.tsx';
import { nameOfPage, pageView } from '../parts/panes.ts';
import { Safe } from '../parts/Safe.tsx';

const LoadingPage = () => (
  <>
    <PageHead />
    <Loading label="Loading" />
  </>
);
export function Cover({ id }: { readonly id: FullPage }) {
  const Page = pageView(id) ?? LoadingPage;
  return (
    <div class="page" data-page={id} role="dialog" aria-modal="true" aria-label={nameOfPage(id)} tabIndex={-1}>
      <Safe head={<PageHead />}>
        <Page />
      </Safe>
    </div>
  );
}
