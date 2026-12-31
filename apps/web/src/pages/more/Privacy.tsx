/** The privacy page, and the button that deletes all data. */
import { useState } from 'preact/hooks';
import { Button, Icon } from '@av/ui';
import { PageHead } from '../../parts/Head.tsx';
import { CONTACT } from '../contact.ts';

const LINES = [
  'No cookies, no ads, no account',
  'Stored only on this device: saved launches, limits, routes',
  'To our server: places and routes with a forecast, page address with the open view',
  'To OpenFreeMap and Mapterhorn: area on the map',
  'To Google Maps, Windy, Meteoblue and ParaglidingEarth, only on a tap: place of the launch or landing',
  'To XCTrack, only on a tap: turnpoints of the route',
  'In shared links: open view, limits',
  'Page views: Cloudflare Web Analytics, without the details in the address',
  'Errors: app version, browser and error message, without location or address',
  CONTACT
];
const GONE = 'Deletes launches, limits, routes and offline areas, in v1 too';
/** Deleted data cannot be restored, so a second tap at the same place keeps them. */
function Clear() {
  const [isAsked, ask] = useState(false);
  return (
    <>
      {isAsked && <p>{GONE}</p>}
      {/* eslint-disable-next-line av/views -- asks again within this page, which no command needs to know */}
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
