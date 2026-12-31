/** Commands of the settings. The limits have a slider (limitslider.ts). */
import { IMPERIAL, METRIC, UNITS, type Units } from '@av/pilot';
import { act, clockNow, define, routeRun, S } from '@av/state';
import { writeLink } from '@av/state/link';
import { choose } from '@av/state/store';
import { land, landNames } from '@av/tokens';
import { linkTo, sendLink } from '../../share/send.ts';

const lastOf: Record<Units['height'], Units> = { m: METRIC, ft: IMPERIAL };
define({
  /** `wind,mph` */
  unit(text) {
    const [key = '', value = ''] = text.split(',');
    const units: readonly string[] = Object.entries(UNITS).find(([name]) => name === key)?.[1] ?? [];
    if (units.includes(value)) S.units = { ...S.units, [key]: value };
  },
  /** Switches between metric and imperial units. A mixture is kept for the way back. */
  units() {
    const { height } = S.units;
    lastOf[height] = S.units;
    S.units = lastOf[height === 'm' ? 'ft' : 'm'];
  },
  heights(from) {
    if (S.above !== (from === 'agl')) act('above');
  },
  shade(value) {
    if (land[S.theme].pages !== value) S.theme = landNames.find(id => land[id].pages === value) ?? S.theme;
    choose('theme');
  },
  version: path => location.assign(`${path}${writeLink(S, clockNow(), { run: routeRun() })}`),
  'send-view': () => sendLink(linkTo({}), async () => undefined),
  words() {
    S.words = !S.words;
  }
});
