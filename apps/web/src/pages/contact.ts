/** The address for questions, and the email that reports a problem. */
import { forecastPlace, middle, momentText, msOf, runAt, S } from '@av/state';

export const CONTACT = 'contact@windmark.app';

/** Read the current view directly. Its URL may be stale and contain private coordinates or a route. */
export function reportLink(): string {
  const { pane, page, t } = S;
  const run = runAt(forecastPlace() ?? middle(), t);
  const fields = new URLSearchParams({
    subject: `Windmark, ${momentText(msOf(t))}`,
    body: [
      '',
      '',
      [pane ?? 'map', page].filter(Boolean).join(' / '),
      run ? `${run.name}, ${new Date(run.forced).toISOString()}` : 'No forecast'
    ].join('\n')
  });
  /* mail apps do not read a plus as a space */
  return `mailto:${CONTACT}?${fields.toString().replace(/\+/g, '%20')}`;
}
