/** Something is wrong: what, where and when go into a mail by themselves. */
import type { IconName } from '@av/tokens/icons';
import { Icon, Svg } from '@av/ui';
import { define } from '../../core/run.ts';
import { S } from '../../core/state.ts';
import { dayOf, hourOf } from '../../core/time.ts';
import { clockNow, look, U } from '../../core/world.ts';
import { picture } from '../../paint/picture.ts';
import { PageHead } from '../../parts/Head.tsx';
import { CONTACT } from './contact.ts';

const WRONG: readonly { readonly icon: IconName; readonly name: string }[] = [
  { icon: 'sock', name: 'Wind' },
  { icon: 'lift', name: 'Lift' },
  { icon: 'cloud', name: 'Cloud' },
  { icon: 'pin', name: 'Launch' }
];
function mailTo(about: string): string {
  const fields = new URLSearchParams({ subject: `Windmark: ${about}`, body: `\n\n${location.href}` });
  /* mail apps show a plus as a plus */
  return `mailto:${CONTACT}?${fields.toString().replace(/\+/g, '%20')}`;
}
export function Report() {
  const spot = S.site;
  const when = `${clockNow().date(dayOf(S.t))} ${U().clock(hourOf(S.t))}`;
  const about = [WRONG[S.wrong]!.name, spot?.name, when].filter(Boolean).join(', ');
  return (
    <>
      <PageHead title="" />
      <div class="report" data-scroll>
        <div class="who">
          {WRONG.map(({ icon, name }, i) => (
            <button key={name} aria-pressed={S.wrong === i} data-act={`wrong:${i}`}>
              <Icon id={icon} size={26} weight={2} />
              {name}
            </button>
          ))}
        </div>
        {spot && (
          <div class="shot">
            <Svg of={picture(spot, S.t, look(spot, S.t), { w: 360, id: 'report' })} />
          </div>
        )}
        <p class="driver-note">
          <Icon id="clock" size={21} weight={2} />
          {about}
        </p>
        <a class="button" data-tone="strong" data-wide href={mailTo(about)}>
          <Icon id="send" size={24} weight={2.2} />
          {CONTACT}
        </a>
      </div>
    </>
  );
}
define({
  wrong(index) {
    S.wrong = Number(index);
  }
});
