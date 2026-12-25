/** Five kinds of wings: one tap sets glide, speed and sink. */
import { WINGS, type WingId } from '@av/pilot';
import type { IconName } from '@av/tokens/icons';
import { Icon, Svg } from '@av/ui';
import { define } from '../core/run.ts';
import { S } from '../core/state.ts';
import { U } from '../core/world.ts';

const HANG_GLIDER =
  '<svg width="26" height="22" viewBox="0 0 24 20" fill="none" stroke="currentColor" stroke-width="2.100" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M1.500 13L12 4l10.500 9L12 10.500zM12 10.500V17"/></svg>';
/** null: a sign of its own. */
const SIGNS: Readonly<Record<WingId, { readonly icon: IconName | null; readonly name: string }>> = {
  school: { icon: 'learn', name: 'School wing' },
  std: { icon: 'glide', name: 'Everyday wing' },
  light: { icon: 'pyramid', name: 'Mountain wing' },
  xc: { icon: 'xc', name: 'Cross-country wing' },
  hang: { icon: null, name: 'Hang glider' }
};
/** The dials still stand where this wing put them. */
function isSet(id: WingId): boolean {
  const { ratio, speed, sink } = WINGS[id];
  return S.wing.ratio === ratio && Math.abs(S.wing.speed - speed) < 0.01 && S.wing.sink === sink;
}
export const Wings = () => (
  <div class="wings" data-later>
    {(Object.keys(SIGNS) as WingId[]).map(id => {
      const { icon, name } = SIGNS[id];
      const { ratio, speed } = WINGS[id];
      return (
        <button
          key={id}
          aria-pressed={isSet(id)}
          data-act={`wing:${id}`}
          aria-label={`${name}: ${ratio} to 1 at ${U().wind(speed)}`}
        >
          {icon ? <Icon id={icon} size={24} weight={2} /> : <Svg of={HANG_GLIDER} />}
          <small>{ratio}</small>
        </button>
      );
    })}
  </div>
);
define({
  wing(id) {
    if (Object.hasOwn(WINGS, id)) S.wing = { ...WINGS[id as WingId] };
  }
});
