// Builds the point windgram panel: chart host, status lines, readout, and the bar (Sounding, Models, back to Top of Lift, key).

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
  // The Sounding takes the chart's place the same way: the hour between steps, the diagram, the values under the pointer.
  const soundingHost = node('div', 'av-windgram-sounding');
  soundingHost.hidden = true;
  const soundingHead = node('div', 'wg-sounding-head');
  const soundingPrev = node('button', 'wg-chip', '‹'), soundingNext = node('button', 'wg-chip', '›');
  soundingPrev.type = soundingNext.type = 'button';
  soundingPrev.ariaLabel = 'Previous hour';
  soundingNext.ariaLabel = 'Next hour';
  const soundingHour = node('span', 'wg-sounding-hour');
  soundingHead.append(soundingPrev, soundingHour, soundingNext);
  const soundingChart = node('div', 'wg-sounding-chart');
  const soundingRead = node('p', 'wg-sounding-read');
  soundingRead.ariaHidden = 'true';
  soundingHost.append(soundingHead, soundingChart, soundingRead);

  const srReadout = node('p', 'windgram-readout');
  srReadout.id = `${idPrefix}-readout`;

  // The bar: back to Top of Lift, Models and the key.
  const bar = node('div', 'av-windgram-bar');
  if (supportsMultiDay) bar.setAttribute('data-day-views', '');
  const compareBtn = node('button', 'wg-models-btn');
  compareBtn.type = 'button';
  compareBtn.ariaLabel = 'Models';
  compareBtn.title = 'Compare models';
  compareBtn.setAttribute('data-point-view', 'models');
  compareBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 6h14M5 12h10M5 18h6"/></svg>';
  compareBtn.hidden = !hasCompare;

  const soundingBtn = node('button', 'wg-models-btn');
  soundingBtn.type = 'button';
  soundingBtn.ariaLabel = 'Sounding';
  soundingBtn.title = 'Sounding';
  soundingBtn.ariaPressed = 'false';
  soundingBtn.setAttribute('data-point-view', 'sounding');
  soundingBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M4 3v18h17M9 18 19 6M8 15l4-1 1-3 1-6" stroke-width="1.8"/></svg>';

  const snapTolBtn = node('button', 'wg-chip is-alt', '↺ TOL');
  snapTolBtn.type = 'button';
  snapTolBtn.title = 'Return cursor to Top of Lift';
  snapTolBtn.hidden = true;

  const keyPop = node('details', 'av-windgram-key-pop');
  const keySummary = node('summary', 'av-windgram-key-btn');
  keySummary.ariaLabel = 'Windgram key';
  keySummary.title = 'Key';
  const keyIcon = node('span', 'av-windgram-key-glyph');
  keyIcon.setAttribute('aria-hidden', 'true');
  keyIcon.innerHTML =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" width="15" height="15" aria-hidden="true">' +
    '<rect x="1" y="1.5" width="10" height="2.2" rx="1" fill="#38bdf8"/>' +
    '<rect x="1" y="4.9" width="10" height="2.2" rx="1" fill="#facc15"/>' +
    '<rect x="1" y="8.3" width="10" height="2.2" rx="1" fill="#f97316"/>' +
    '</svg>';
  keySummary.append(keyIcon);
  const keyCard = node('div', 'av-windgram-key');
  keyPop.append(keySummary, keyCard);
  bar.append(snapTolBtn, soundingBtn, compareBtn, keyPop);

  section.append(chartHost, compareHost, soundingHost, liftSummary, time, profileStatus, incomplete, srReadout);
  if (barHost) barHost.replaceChildren(bar); else section.append(bar);
  container.replaceChildren(section);

  return {
    section, time, liftSummary, profileStatus, incomplete, chartHost, compareHost, srReadout, bar,
    compareBtn, snapTolBtn, keyPop, keySummary, keyCard,
    sounding: { host: soundingHost, head: soundingHead, button: soundingBtn, prev: soundingPrev, next: soundingNext, hour: soundingHour, chart: soundingChart, read: soundingRead },
  };
}
