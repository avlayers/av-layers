// Builds the point windgram panel: chart host, status lines, readout, and the bar (the view switch, Models, key).

/** Creates an element with an optional class and text. */
function elementFactory(owner: Document) {
  return <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
    const el = owner.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
}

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
  const chartHost = node('div', 'av-windgram-host av-chart');
  // The Models view takes the chart's place, so comparing adds no height to the card.
  const compareHost = node('div', 'av-windgram-compare');
  compareHost.hidden = true;
  // The Sounding takes the chart's place the same way: the hour between steps, then the diagram.
  const soundingHost = node('div', 'av-windgram-sounding');
  soundingHost.hidden = true;
  const soundingHead = node('div', 'wg-sounding-head');
  const soundingPrev = node('button', 'wg-chip', '‹'), soundingNext = node('button', 'wg-chip', '›');
  soundingPrev.type = soundingNext.type = 'button';
  soundingPrev.ariaLabel = 'Previous hour';
  soundingNext.ariaLabel = 'Next hour';
  const soundingHour = node('span', 'wg-sounding-hour');
  soundingHead.append(soundingPrev, soundingHour, soundingNext);
  const soundingChart = node('div', 'wg-sounding-chart av-chart');
  soundingHost.append(soundingHead, soundingChart);
  // The Meteogram takes the chart's place too; it takes focus for hour stepping.
  const meteogramHost = node('div', 'av-windgram-meteogram');
  meteogramHost.hidden = true;

  const srReadout = node('p', 'sr-only');
  srReadout.id = `${idPrefix}-readout`;
  srReadout.role = 'status';
  srReadout.ariaLive = 'polite';
  srReadout.ariaAtomic = 'true';
  meteogramHost.tabIndex = 0;
  meteogramHost.role = 'group';
  meteogramHost.ariaLabel = 'Meteogram. Use arrow keys to change hours.';
  meteogramHost.setAttribute('aria-describedby', srReadout.id);

  // The bar: the view switch, Models and the key.
  const bar = node('div', 'av-windgram-bar');
  if (supportsMultiDay) bar.setAttribute('data-day-views', '');
  const compareBtn = node('button', 'wg-models-btn');
  compareBtn.type = 'button';
  compareBtn.ariaLabel = 'Models';
  compareBtn.title = 'Compare models';
  compareBtn.setAttribute('data-point-view', 'models');
  compareBtn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 6h14M5 12h10M5 18h6"/></svg>';
  compareBtn.hidden = !hasCompare;

  // Windgram | Sounding | Meteogram: the shown view is pressed.
  const views = node('div', 'wg-views');
  views.role = 'group';
  views.ariaLabel = 'View';
  const viewButton = (view: 'windgram' | 'sounding' | 'meteogram', label: string, path: string, weight = 2.2) => {
    const button = node('button', 'wg-view-btn');
    button.type = 'button';
    button.ariaLabel = button.title = label;
    button.ariaPressed = String(view === 'windgram');
    button.setAttribute('data-point-view', view);
    button.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="${weight}" stroke-linecap="round" aria-hidden="true"><path d="${path}"/></svg>`;
    views.append(button);
    return button;
  };
  const windgramBtn = viewButton('windgram', 'Windgram', 'M4 20V4M4 20h16M8 16l3-5 3 3 5-8');
  const soundingBtn = viewButton('sounding', 'Sounding', 'M4 3v18h17M9 18 19 6M8 15l4-1 1-3 1-6', 1.8);
  const meteogramBtn = viewButton('meteogram', 'Meteogram', 'M6 20v-4M10 20v-7M14 20v-3M18 20v-6M4 9c3-4 6 1 9-2s5-3 7-2');

  const keyPop = node('details', 'pop av-windgram-key-pop');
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
  const keyCard = node('div', 'pop-body av-windgram-key');
  keyPop.append(keySummary, keyCard);
  bar.append(views, compareBtn, keyPop);

  section.append(chartHost, compareHost, soundingHost, meteogramHost, liftSummary, time, profileStatus, incomplete, srReadout);
  if (barHost) barHost.replaceChildren(bar); else section.append(bar);
  container.replaceChildren(section);

  return {
    section, time, liftSummary, profileStatus, incomplete, chartHost, compareHost, srReadout, bar,
    compareBtn, keyPop, keySummary, keyCard,
    windgramBtn,
    sounding: { host: soundingHost, head: soundingHead, button: soundingBtn, prev: soundingPrev, next: soundingNext, hour: soundingHour, chart: soundingChart },
    meteogram: { host: meteogramHost, button: meteogramBtn },
  };
}
