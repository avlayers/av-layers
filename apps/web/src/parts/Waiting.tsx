/** An open pane whose code is still loading. */
import { S } from '../core/state.ts';
import { Head } from './Head.tsx';
import { Nothing } from './Nothing.tsx';

export const Waiting = () => (
  <>
    <Head title={(S.pane === 'launch' && S.site?.name) || ''} />
    <Nothing of={null} />
  </>
);
