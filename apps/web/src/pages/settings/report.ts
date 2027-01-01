/** The email that reports a problem. */
import { forecastPlace, middle, momentText, msOf, runAt, S } from '@av/state';
import { CONTACT } from '../contact.ts';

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
