/** The address for questions, and the email that reports a problem. */
import { runAt } from '../core/forecast.ts';
import { momentText, msOf } from '../core/clock.ts';
import { S } from '../core/state.ts';

export const CONTACT = 'contact@windmark.app';

/** An email with the open view, its forecast and the browser. */
export function reportLink(): string {
  const { site, t } = S;
  const run = site && runAt(site, t);
  const fields = new URLSearchParams({
    subject: ['Windmark', site?.name, momentText(msOf(t))].filter(Boolean).join(', '),
    body: [
      '',
      '',
      location.href,
      run ? `${run.name}, ${new Date(run.cycle).toISOString()}` : 'No forecast',
      navigator.userAgent
    ].join('\n')
  });
  /* mail apps do not read a plus as a space */
  return `mailto:${CONTACT}?${fields.toString().replace(/\+/g, '%20')}`;
}
