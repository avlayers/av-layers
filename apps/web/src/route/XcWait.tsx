/** In place of the XC finder and of its list: the search, or no signal for it. */
import { isOnline } from '@av/state/view';
import { Blank, Loading } from '@av/ui';

export const XcWait = ({ online = isOnline() }: { readonly online?: boolean }) =>
  online ? (
    <div class="picture-wait">
      <Loading label="Finding XC routes" />
    </div>
  ) : (
    <div class="wave-blank">
      <Blank size="tile" icon="nosignal" label="No signal" retry="retry" />
    </div>
  );
