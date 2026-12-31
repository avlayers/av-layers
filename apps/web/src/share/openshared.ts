/** The way from the page of a shared link into the app. */
import { define, launchPage, openPane, S } from '@av/state';
import { flyTo } from '../map/camera.ts';
import { PLACE_SCALE } from '../places/open.ts';

/** The launch on the page of the sender. */
function open(): void {
  openPane('launch', { page: launchPage(S) });
  if (S.site) flyTo(S.site.at, Math.max(S.map.k, PLACE_SCALE));
}
define({ 'shared-open': open });
