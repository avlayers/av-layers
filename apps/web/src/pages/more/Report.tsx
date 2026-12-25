/** Reporting a problem: an email with the topic, the place and the time. */
import type { IconName } from '@av/tokens/icons';
import { Icon, Svg } from '@av/ui';
import { assess } from '../../core/assessment.ts';
import { clockNow } from '../../core/clock.ts';
import { runAt } from '../../core/forecast.ts';
import { format } from '../../core/format.ts';
import { define } from '../../core/run.ts';
import { S } from '../../core/state.ts';
import { dayOf, hourOf } from '../../core/time.ts';
import { picture } from '../../paint/picture.ts';
import { PageHead } from '../../parts/Head.tsx';
import { CONTACT } from './contact.ts';

const TOPICS: readonly { readonly icon: IconName; readonly name: string }[] = [
  { icon: 'sock', name: 'Wind' },
  { icon: 'lift', name: 'Lift' },
  { icon: 'cloud', name: 'Cloud' },
  { icon: 'pin', name: 'Launch' }
];
function mailTo(about: string): string {
  const run = S.site && runAt(S.site, S.t);
  const forecast = run ? `${run.name}, ${new Date(run.cycle).toISOString()}` : 'No forecast';
  const fields = new URLSearchParams({
    subject: `Windmark: ${about}`,
    body: ['', '', location.href, forecast, navigator.userAgent].join('\n')
  });
  /* mail apps do not read a plus as a space */
  return `mailto:${CONTACT}?${fields.toString().replace(/\+/g, '%20')}`;
}
export function Report() {
  const spot = S.site;
  const when = `${clockNow().date(dayOf(S.t))} ${format().clock(hourOf(S.t))}`;
  const about = [TOPICS[S.reportTopic]!.name, spot?.name, when].filter(Boolean).join(', ');
  return (
    <>
      <PageHead />
      <div class="report" data-scroll>
        <div class="who">
          {TOPICS.map(({ icon, name }, i) => (
            <button key={name} aria-pressed={S.reportTopic === i} data-act={`wrong:${i}`}>
              <Icon id={icon} size="lg" />
              {name}
            </button>
          ))}
        </div>
        {spot && (
          <div class="shot">
            <Svg of={picture(spot, S.t, assess(spot, S.t), { w: 360, id: 'report' })} />
          </div>
        )}
        <p class="driver-note">
          <Icon id="clock" />
          {about}
        </p>
        <a class="button" data-tone="strong" data-wide href={mailTo(about)}>
          <Icon id="send" size="lg" />
          {CONTACT}
        </a>
      </div>
    </>
  );
}
define({
  wrong(index) {
    S.reportTopic = Number(index);
  }
});
