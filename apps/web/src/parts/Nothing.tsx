/** Shown in place of data that is loading or missing. */
import type { Reading } from '@av/feed';
import { Blank, Button, Icon, Loading } from '@av/ui';

const WORDS = {
  outside: 'No forecast here',
  offline: 'No signal. This place is not saved on the phone',
  unserved: 'Not available yet'
} as const;
export function Nothing({ of }: { readonly of: Reading<unknown> | null }) {
  if (of?.state !== 'blank')
    return (
      <div class="picture-wait">
        <Loading label="Loading" />
      </div>
    );
  if (of.why === 'failed')
    return (
      <div class="nothing">
        <Button act="retry" label="Loading failed. Try again" tone="strong">
          <Icon id="off" size="lg" />
          <Icon id="loop" size="lg" />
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
