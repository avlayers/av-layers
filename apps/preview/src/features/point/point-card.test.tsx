import { expect, it, vi } from 'vitest';
import { render } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { Window } from 'happy-dom';
import { STAR_FLAG_STORM, STAR_FLAG_WET, type PointCardStars, type PointCardValues } from '@av/client';
import { createStartup } from '../../app/startup';
import { createPreviewStore } from '../../stores/app-store';
import { PlaceName, PointCard, roseLabel, SaveStar, Verdict } from './point-card';

const values = { windFromDeg: 270, windMps: 5, gustMps: 9 } as PointCardValues;

it('says the ground wind and the launch sectors, and when the sectors come from terrain', () => {
  const sectors = 2 | 1 << 2 | 2 << 14;
  expect(roseLabel(values, 'metric')).toBe('Wind from the west, 18 km/h, gusts 32');
  expect(roseLabel(values, 'metric', sectors)).toBe('Wind from the west, 18 km/h, gusts 32. Good wind N, NW · possible NE');
  expect(roseLabel(values, 'metric', sectors, true)).toBe('Wind from the west, 18 km/h, gusts 32. Good wind N, NW · possible NE (from terrain)');
  expect(roseLabel(null, 'metric', 2)).toBe('Ground wind unavailable. Good wind N');
});

const stars = (over: Partial<PointCardStars>): PointCardStars => ({ status: 'valid', stars: 3.5, factor: 'climb', flags: 0, text: '3.5★ (limited by climb)', ...over });
const verdict = (over: Partial<PointCardStars>) => renderToString(<Verdict stars={stars(over)} />);

it('shows the rating as the legend writes it, what limits it only in its title and label', () => {
  expect(verdict({})).toBe('<span class="point-stars" role="img" aria-label="3.5★ (limited by climb)" title="3.5★ (limited by climb)">3½★</span>');
  expect(verdict({ stars: 0.5, factor: 'height' })).toContain('½★');
  expect(verdict({ stars: 0, factor: 'no-thermals' })).toBe('');
  expect(verdict({ status: 'unavailable', stars: null })).toBe('');
});

it('flags a wet rated hour and keeps a hazard\'s own glyph, its words only in the label', () => {
  // The audit's wet 3½★ hour: the rain flag shows beside the stars.
  const wet = verdict({ flags: STAR_FLAG_WET });
  expect(wet).toContain('3½★');
  expect(wet).toContain('aria-label="Rain"');
  expect(wet).not.toContain('data-hazard');
  expect(verdict({ flags: STAR_FLAG_STORM })).toContain('aria-label="Storm nearby"');
  const hazard = verdict({ status: 'hazard', stars: null, factor: 'wind-aloft', flags: STAR_FLAG_WET });
  expect(hazard).not.toContain('★');
  expect(hazard).toContain('data-hazard');
  expect(hazard).toContain('aria-label="Wind aloft · Rain"');
  expect(verdict({ status: 'hazard', stars: null, factor: null })).toContain('aria-label="Hazard"');
});

it('renders SaveStar with pressed state and clear labels', () => {
  const unsaved = renderToString(<SaveStar saved={false} onToggle={() => {}} />);
  expect(unsaved).toContain('aria-pressed="false"');
  expect(unsaved).toContain('aria-label="Save place"');
  const saved = renderToString(<SaveStar saved={true} onToggle={() => {}} />);
  expect(saved).toContain('aria-pressed="true"');
  expect(saved).toContain('aria-label="Remove saved place"');
  expect(saved).toContain('#ffc83d');
});

it('edits a saved place name in place: Enter and blur commit, Escape cancels', async () => {
  const win = new Window();
  const doc = win.document as unknown as Document;
  const DomEvent = win.Event as unknown as typeof Event;
  const DomKeyEvent = win.KeyboardEvent as unknown as typeof KeyboardEvent;
  const prevDoc = globalThis.document;
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  globalThis.document = doc;
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const onRename = vi.fn();
  try {
    render(<PlaceName name="45.812°, 6.251°" open={true} onRename={onRename} />, host);
    const button = host.querySelector<HTMLButtonElement>('button.point-place-edit')!;
    expect(button.textContent).toBe('45.812°, 6.251°');
    button.click();
    await flush();
    let input = host.querySelector<HTMLInputElement>('input.point-place-input')!;
    expect(input.value).toBe('45.812°, 6.251°');
    input.value = 'North Ridge';
    input.dispatchEvent(new DomEvent('input', { bubbles: true }));
    await flush();
    input.dispatchEvent(new DomKeyEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onRename).toHaveBeenCalledWith('North Ridge');

    // Escape cancels without calling onRename.
    onRename.mockClear();
    host.querySelector<HTMLButtonElement>('button.point-place-edit')!.click();
    await flush();
    input = host.querySelector<HTMLInputElement>('input.point-place-input')!;
    input.value = 'Ignored';
    input.dispatchEvent(new DomEvent('input', { bubbles: true }));
    await flush();
    input.dispatchEvent(new DomKeyEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(onRename).not.toHaveBeenCalled();
    expect(host.querySelector('input.point-place-input')).toBeNull();
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});


it('heads a named launch with catalogue MSL and shows signed ceiling clearance above it', () => {
  const store = createPreviewStore(createStartup('', null).initial);
  store.writer.point({ open: true, location: 'Planfait', elevationM: 867, site: { lat: 45.85, lon: 6.22, altitude: 960 },
    card: { ...values, liftMslM: 983, liftAglM: 116, dryTopMslM: 1210, dryTopAglM: 343, cloudBase: false, noLift: false, stars: null, climbMps: 1 } });
  const card = () => renderToString(<PointCard store={store} commands={{} as never} />);
  expect(card()).toContain('960 m');
  expect(card()).toContain('23 m');
  expect(card()).toContain('250 m <span class="point-ref">↑ Launch</span>');
  expect(card()).not.toContain('116 m');
  store.writer.point({ card: { ...store.view.point.value.card!, liftMslM: 940, dryTopMslM: 930 } });
  expect(card()).toContain('data-below-launch');
  expect(card()).toContain('-20 m');
  expect(card()).toContain('<span data-below-launch>-30 m <span class="point-ref">↑ Launch</span></span>');
  store.writer.intent({ reference: 'msl' });
  expect(card()).toContain('↓ 20 m');
  expect(card()).toContain('930 m <span class="point-ref">MSL</span>');
  store.writer.intent({ reference: 'agl' });
  store.writer.point({ site: undefined, card: { ...store.view.point.value.card!, dryTopMslM: undefined, dryTopAglM: 343 } });
  expect(card()).toContain('343 m <span class="point-ref">AGL</span>');
});
