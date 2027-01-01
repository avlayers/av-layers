/** Buttons that open a place in the maps apps of the device, and how such a link opens. */
import type { LatLon } from '@av/pilot';
import { Icon } from '@av/ui';
import { deviceNow } from '../dom/device.ts';
import { mapsApps } from './elsewhere.ts';

/** A web link opens outside of the installed app, where the maps app can take it; a `geo:` link in a new tab would leave an empty tab behind. */
export const opening = (href: string) => (href.startsWith('https:') ? { target: '_blank', rel: 'noreferrer' } : {});
export const InMaps = ({ at, name }: { readonly at: LatLon; readonly name: string }) =>
  mapsApps(at, name, deviceNow()).map(({ app, href }) => (
    <a key={href} class="button" data-wide="" href={href} {...opening(href)}>
      <Icon id="pin" size="lg" />
      {app ? `Open in ${app}` : 'Open in maps app'}
    </a>
  ));
