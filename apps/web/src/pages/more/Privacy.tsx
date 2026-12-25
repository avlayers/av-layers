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
/** Needs a second tap, because deleted data cannot be restored. */
function Clear() {
  const [isSure, ask] = useState(false);
  if (!isSure)
    return (
      <button class="button" data-wide type="button" onClick={() => ask(true)}>
        <Icon id="trash" />
        Delete all data
      </button>
    );
  return (
    <Button act="wipe" label="Delete launches, limits, routes and saved areas" tone="strong" wide>
      <Icon id="trash" />
      Delete permanently
    </Button>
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
