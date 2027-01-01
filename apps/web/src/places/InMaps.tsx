/** Buttons that open a place in the maps apps of the device. */
import type { LatLon } from '@av/pilot';
import { Icon } from '@av/ui';
import { deviceNow } from '../dom/device.ts';
import { mapsApps, opening } from './elsewhere.ts';

export const InMaps = ({ at, name }: { readonly at: LatLon; readonly name: string }) =>
  mapsApps(at, name, deviceNow()).map(({ app, href }) => (
    <a key={href} class="button" data-wide="" href={href} {...opening(href)}>
      <Icon id="pin" size="lg" />
      {app ? `Open in ${app}` : 'Open in maps app'}
    </a>
  ));
