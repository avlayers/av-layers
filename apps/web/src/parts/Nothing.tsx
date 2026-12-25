/** The place of an answer that is not there: on its way, not loaded, out of reach without a signal, or nowhere to be had. */
import type { Reading } from '@av/feed';
import { Blank, Button, Icon, Loading } from '@av/ui';

const WORDS = {
  outside: 'No forecast here',
  offline: 'No signal, and this place is not on the phone',
  unserved: 'No server has this yet'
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
        <Button act="retry" label="It did not load. Try again" tone="strong">
          <Icon id="off" size={26} />
          <Icon id="loop" size={26} />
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
