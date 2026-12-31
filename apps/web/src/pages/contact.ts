/** The address for questions, and the email that reports a problem. */
import { forecastPlace } from '../core/bars.ts';
import { momentText, msOf } from '../core/clock.ts';
import { runAt } from '../core/forecast.ts';
import { middle, S } from '../core/state.ts';

export const CONTACT = 'contact@windmark.app';

/** An email with the open view, its forecast and the browser. */
export function reportLink(): string {
  const { site, t } = S;
  const run = runAt(forecastPlace() ?? middle(), t);
  const fields = new URLSearchParams({
    subject: ['Windmark', site?.name, momentText(msOf(t))].filter(Boolean).join(', '),
    body: [
      '',
      '',
      location.href,
      run ? `${run.name}, ${new Date(run.forced).toISOString()}` : 'No forecast',
      navigator.userAgent
    ].join('\n')
  });
  /* mail apps do not read a plus as a space */
  return `mailto:${CONTACT}?${fields.toString().replace(/\+/g, '%20')}`;
}
