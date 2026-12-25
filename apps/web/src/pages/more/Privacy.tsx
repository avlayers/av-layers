/** The privacy page, and the button that deletes all data. */
import { useState } from 'preact/hooks';
import { Button, Icon } from '@av/ui';
import { PageHead } from '../../parts/Head.tsx';
import { CONTACT } from './contact.ts';

const LINES = [
  'No cookies, no ads, no account. Your launches, limits and routes stay on this device.',
  "To get you a forecast, the app asks our server about the spot you're looking at. The page address holds what you have open, so our server sees that too when you load or share it.",
  'The map comes from OpenFreeMap and Mapterhorn. They see which area you look at.',
  'We count page views with Cloudflare Web Analytics, without the details in the address.',
  CONTACT
];
const GONE = 'Your launches, limits, routes and saved areas will be gone, in v1 too.';
/** Deleted data cannot be restored, so a second tap at the same place keeps them. */
function Clear() {
  const [isAsked, ask] = useState(false);
  return (
    <>
      {isAsked && <p>{GONE}</p>}
      <button class="button" data-wide type="button" onClick={() => ask(!isAsked)}>
        <Icon id={isAsked ? 'undo' : 'trash'} />
        {isAsked ? 'Keep data' : 'Delete all data'}
      </button>
      {isAsked && (
        <Button act="wipe" label="Delete permanently" tone="strong" wide>
          <Icon id="trash" />
          Delete permanently
        </Button>
      )}
    </>
  );
}
export const Privacy = () => (
  <>
    <PageHead />
    <div class="words" data-scroll>
      {LINES.map(line => (
        <p key={line}>{line}</p>
      ))}
      <Clear />
    </div>
  </>
);
