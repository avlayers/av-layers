/** Commands of the settings. The limits have a slider (limitslider.ts). */
import { IMPERIAL, METRIC, UNITS, type Units } from '@av/pilot';
import { update, act, define, S, toast } from '@av/state';
import { choose } from '@av/state/store';
import { land, landNames } from '@av/tokens';
import { linkTo, pendingLabel, sendLink, viewLink } from '../../share/send.ts';

const lastOf: Record<Units['height'], Units> = { m: METRIC, ft: IMPERIAL };
define({
  /** `wind,mph` */
  unit(text) {
    const [key = '', value = ''] = text.split(',');
    const units: readonly string[] = Object.entries(UNITS).find(([name]) => name === key)?.[1] ?? [];
    if (units.includes(value)) update(S, { units: { ...S.units, [key]: value } });
  },
  /** Switches between metric and imperial units. A mixture is kept for the way back. */
  units() {
    const { height } = S.units;
    lastOf[height] = S.units;
    update(S, { units: lastOf[height === 'm' ? 'ft' : 'm'] });
  },
  heights(from) {
    if (S.above !== (from === 'agl')) act('above');
  },
  shade(value) {
    if (land[S.theme].pages !== value) update(S, { theme: landNames.find(id => land[id].pages === value) ?? S.theme });
    choose('theme');
  },
  version(path) {
    const { query } = viewLink({});
    if (query === null) return toast('route', pendingLabel());
    location.assign(`${path}${query}`);
  },
  'send-view'() {
    const url = linkTo({});
    if (!url) return act('show:share');
    return sendLink(url);
  },
  words() {
    update(S, { words: !S.words });
  }
});
