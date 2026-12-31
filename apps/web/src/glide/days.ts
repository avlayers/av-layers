import { latLon } from '@av/pilot';
import { provideBars } from '@av/state';
import { glideBarNow, glideBars, glideStart } from '@av/state/glide';

provideBars('glide', {
  bars: glideBars,
  name: () => glideStart()?.spot?.name || 'Glide',
  place: () => {
    const start = glideStart();
    return start && latLon(start.at);
  },
  now: glideBarNow,
  has: () => glideStart() !== null
});
