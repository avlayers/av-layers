/** What the app knows of you, and how to make it forget. */
import { useState } from 'preact/hooks';
import { Button, Icon } from '@av/ui';
import { PageHead } from '../../parts/Head.tsx';
import { CONTACT } from './contact.ts';

const LINES = [
  'No cookies and no ad tracking. Your launches, limits and routes stay on this phone.',
  'A forecast is asked for by its place: our server gets the position you look at, to about ten metres. OpenFreeMap and Mapterhorn, who serve the map, see which part of it you open.',
  'Visits are counted with Cloudflare Web Analytics.',
  CONTACT
];
/** Two taps: launches, routes and saved areas do not come back. */
function Clear() {
  const [isSure, ask] = useState(false);
  if (!isSure)
    return (
      <button class="button" data-wide type="button" onClick={() => ask(true)}>
        <Icon id="trash" size={22} weight={2} />
        Clear this phone
      </button>
    );
  return (
    <Button act="wipe" label="Clear launches, limits, routes and saved areas" tone="strong" wide>
      <Icon id="trash" size={22} weight={2} />
      Clear everything, for good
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
