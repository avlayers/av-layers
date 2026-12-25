/** The privacy page, and the button that deletes all data. */
import { useState } from 'preact/hooks';
import { Button, Icon } from '@av/ui';
import { PageHead } from '../../parts/Head.tsx';
import { CONTACT } from './contact.ts';

const LINES = [
  'No cookies and no advertising. Your launches, limits and routes are stored on this device only.',
  'To load a forecast, the app sends the position you view to our server, accurate to about ten metres. OpenFreeMap and Mapterhorn provide the map and receive the area you open.',
  'Page views are counted with Cloudflare Web Analytics.',
  CONTACT
];
/** Deleted data cannot be restored, so a second tap at the same place keeps them. */
function Clear() {
  const [isAsked, ask] = useState(false);
  return (
    <>
      <button class="button" data-wide type="button" onClick={() => ask(!isAsked)}>
        <Icon id={isAsked ? 'undo' : 'trash'} />
        {isAsked ? 'Keep data' : 'Delete all data'}
      </button>
      {isAsked && (
        <Button act="wipe" label="Delete launches, limits, routes and saved areas" tone="strong" wide>
          <Icon id="trash" />
          Delete permanently
        </Button>
      )}
    </>
  );
}
export const Privacy = () => (
  <>
    <PageHead title="" />
    <div class="words" data-scroll>
      {LINES.map(line => (
        <p key={line}>{line}</p>
      ))}
      <Clear />
    </div>
  </>
);
