/** Wing types. Each sets glide ratio, speed and sink. */
import { WING_IDS, WINGS, type WingId } from '@av/pilot';
import type { IconName } from '@av/tokens/icons';
import { Icon } from '@av/ui';
import { format } from '../core/format.ts';
import { define, named } from '../core/run.ts';
import { S } from '../core/state.ts';

const SIGNS: Readonly<Record<WingId, { readonly icon: IconName; readonly name: string }>> = {
  school: { icon: 'learn', name: 'School wing' },
  std: { icon: 'glide', name: 'Standard wing' },
  light: { icon: 'pyramid', name: 'Mountain wing' },
  xc: { icon: 'xc', name: 'Cross-country wing' },
  hang: { icon: 'hang', name: 'Hang glider' }
};
/** Whether the settings are still those of this wing. */
function isSet(id: WingId): boolean {
  const { ratio, speed, sink } = WINGS[id];
  return S.wing.ratio === ratio && Math.abs(S.wing.speed - speed) < 0.01 && S.wing.sink === sink;
}
export const Wings = () => (
  <div class="wings" data-later>
    {WING_IDS.map(id => {
      const { icon, name } = SIGNS[id];
      const { ratio, speed } = WINGS[id];
      return (
        <button
          key={id}
          aria-pressed={isSet(id)}
          data-act={`wing:${id}`}
          aria-label={`${name}: glide ratio ${ratio} at ${format().wind(speed)}`}
        >
          <Icon id={icon} size="lg" />
          <small>{ratio}</small>
        </button>
      );
    })}
  </div>
);
define({
  wing(id) {
    S.wing = { ...WINGS[named(WING_IDS, id)] };
  }
});
