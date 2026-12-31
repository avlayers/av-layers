/** Selecting an area on the map to save it for offline use. */
import { Icon, IconButton } from '@av/ui';
import { Head } from '../parts/Head.tsx';
import type { PaneView } from '../parts/panes.ts';
import { weightNow } from './square.ts';
import { paneIcons } from '@av/tokens/pane-icons';

function Frame() {
  const weight = weightNow();
  return (
    <Head
      tools={
        <span class="sizer">
          <IconButton act="area-size:-1" icon={paneIcons.minus} label="Smaller" word="" bold />
          <output class="numbers">{weight}</output>
          <IconButton act="area-size:1" icon="plus" label="Larger" word="" bold />
        </span>
      }
    >
      <button class="button" data-tone="plan" data-act="area-keep" aria-label="Download">
        <Icon id="save" size="lg" />
      </button>
    </Head>
  );
}
export const framePane: PaneView = {
  Body: Frame,
  isAlone: true
};
