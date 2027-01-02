/** Shown in place of data that is loading or missing. */
import type { Reading } from '@av/feed';
import { REASONS } from '@av/pilot';
import { Blank, Loading } from '@av/ui';

interface NothingProps {
  readonly of: Reading<unknown> | null;
}
const { icon, name: label } = REASONS.offline;
const MISSING = {
  outside: { icon: 'globe', label: 'No forecast for this location' },
  offline: { icon, label },
  failed: { icon: 'off', label: 'Not loaded' },
  preparing: { icon: 'off', label: 'Not loaded' },
  unserved: { icon: 'globe', label: 'No data yet' }
} as const;
/** In place of a picture that has a line of values above it. It is as high, so nothing moves once it is there. */
export const NoPicture = (props: NothingProps) => (
  <>
    <div class="values" />
    <Nothing {...props} />
  </>
);
export function Nothing({ of }: NothingProps) {
  if (of?.state !== 'blank')
    return (
      <div class="picture-wait">
        <Loading label="Loading" />
      </div>
    );
  return (
    <div class="nothing">
      <Blank {...MISSING[of.why]} size="tile" retry={of.why === 'unserved' ? undefined : 'retry'} />
    </div>
  );
}
