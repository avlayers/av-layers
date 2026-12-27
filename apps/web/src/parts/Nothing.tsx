/** Shown in place of data that is loading or missing. */
import type { Reading } from '@av/feed';
import { REASONS } from '@av/pilot';
import { Blank, Button, Icon, Loading } from '@av/ui';

interface NothingProps {
  readonly of: Reading<unknown> | null;
}
const WORDS = {
  outside: 'No forecast for this location',
  offline: REASONS.offline.name,
  unserved: 'No data yet'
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
  if (of.why === 'failed')
    return (
      <div class="nothing">
        <Button act="retry" label="Loading failed. Retry" tone="strong">
          <Icon id="refresh" size="lg" />
          Retry
        </Button>
      </div>
    );
  return (
    <div class="nothing">
      <Blank
        icon={of.why === 'offline' ? 'nosignal' : 'globe'}
        label={WORDS[of.why]}
        size="tile"
        {...(of.why === 'unserved' ? {} : { act: 'retry' })}
      />
    </div>
  );
}
