/** Shown in place of data that is loading or missing. */
import type { Reading } from '@av/feed';
import { REASONS } from '@av/pilot';
import { Blank, Loading } from '@av/ui';

interface NothingProps {
  readonly of: Reading<unknown> | null;
  /** A row in a list, rather than in place of a picture. */
  readonly isRow?: boolean;
}
const { icon, name: label } = REASONS.offline;
const MISSING = {
  outside: { icon: 'globe', label: 'No forecast for this location' },
  offline: { icon, label },
  failed: { icon: 'off', label: 'Not loaded' },
  unserved: { icon: 'globe', label: 'No data yet' }
} as const;
/** In place of a picture that has a line of values above it. It is as high, so nothing moves once it is there. */
export const NoPicture = (props: NothingProps) => (
  <>
    <div class="values" />
    <Nothing {...props} />
  </>
);
export function Nothing({ of, isRow }: NothingProps) {
  if (of?.state !== 'blank')
    return isRow ? (
      <div role="status">
        <Blank label="Loading" />
      </div>
    ) : (
      <div class="picture-wait">
        <Loading label="Loading" />
      </div>
    );
  const blank = (
    <Blank {...MISSING[of.why]} size={isRow ? 'row' : 'tile'} retry={of.why === 'unserved' ? undefined : 'retry'} />
  );
  return isRow ? blank : <div class="nothing">{blank}</div>;
}
