// Builds the point windgram panel: chart host, status lines, readout, and the bar (Models, back to Top of Lift, key).

import { elementFactory } from './panel-dom.ts';

/** Replaces the container content with the panel, and `barHost`'s with the bar when given; returns the nodes the controller updates. */
export function buildPointPanel(owner: Document, container: HTMLElement, idPrefix: string, supportsMultiDay: boolean, hasCompare = false, barHost?: HTMLElement) {
  const node = elementFactory(owner);
  const section = node('section', 'av-point-series av-windgram-panel');
  const time = node('p', 'av-point-time');
  const liftSummary = node('p', 'av-windgram-lift-summary');
  const profileStatus = node('p', 'av-windgram-profile-status');
  profileStatus.role = 'status';
  const incomplete = node('p', 'av-point-incomplete', 'Some hours missing');
  incomplete.role = 'status';
  const chartHost = node('div', 'av-windgram-host');
  // The Models view takes the chart's place, so comparing adds no height to the card.
  const compareHost = node('div', 'av-windgram-compare');
  compareHost.hidden = true;

  const srReadout = node('p', 'windgram-readout');
  srReadout.id = `${idPrefix}-readout`;

  // The bar: back to Top of Lift, Models and the key.
  const bar = node('div', 'av-windgram-bar');
  if (supportsMultiDay) bar.setAttribute?.('data-day-views', '');
  const compareBtn = node('button', 'wg-models-btn');
  compareBtn.type = 'button';
  compareBtn.ariaLabel = 'Models';
  compareBtn.title = 'Compare models';
  compareBtn.setAttribute?.('data-point-view', 'models');
  compareBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 6h14M5 12h10M5 18h6"/></svg>';
  compareBtn.hidden = !hasCompare;

  const snapTolBtn = node('button', 'wg-chip is-alt', '↺ TOL');
  snapTolBtn.type = 'button';
  snapTolBtn.title = 'Return cursor to Top of Lift';
  snapTolBtn.hidden = true;

  const keyPop = node('details', 'av-windgram-key-pop');
  keyPop.addEventListener('toggle', () => {
    if (!keyPop.open) return;
    const siblingInfo = container.parentElement?.querySelector?.<HTMLDetailsElement>('#point-settings[open]');
    if (siblingInfo) siblingInfo.open = false;
  });
  const keySummary = node('summary', 'av-windgram-key-btn');
  keySummary.ariaLabel = 'Windgram key';
  keySummary.title = 'Key';
  const keyIcon = node('span', 'av-windgram-key-glyph');
  keyIcon.setAttribute?.('aria-hidden', 'true');
  keyIcon.innerHTML =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" width="15" height="15" aria-hidden="true">' +
    '<rect x="1" y="1.5" width="10" height="2.2" rx="1" fill="#38bdf8"/>' +
    '<rect x="1" y="4.9" width="10" height="2.2" rx="1" fill="#facc15"/>' +
    '<rect x="1" y="8.3" width="10" height="2.2" rx="1" fill="#f97316"/>' +
    '</svg>';
  keySummary.append(keyIcon);
  const keyCard = node('div', 'av-windgram-key');
  keyPop.append(keySummary, keyCard);
  bar.append(snapTolBtn, compareBtn, keyPop);

  section.append(chartHost, compareHost, liftSummary, time, profileStatus, incomplete, srReadout);
  if (barHost) barHost.replaceChildren(bar); else section.append(bar);
  container.replaceChildren(section);

  return {
    section, time, liftSummary, profileStatus, incomplete, chartHost, compareHost, srReadout, bar,
    compareBtn, snapTolBtn, keyPop, keyCard,
  };
}
