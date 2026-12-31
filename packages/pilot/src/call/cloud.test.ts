import { describe, expect, it } from 'vitest';
import { read, type Hour } from '@av/air';
import { GROUND, noon, QUIET, say, slope } from '../../test/noon.ts';
import { facts } from '../facts.ts';
import { cloudCheck } from './cloud.ts';
import { callText } from './index.ts';

const cover = (low: number, mid = 0): Hour['cover'] => ({ all: Math.max(low, mid), low, mid, high: 0 });
const cumulus = (base: number): Hour['lift'] => ({ ...noon().lift, base, clouds: 'cumulus' });
const at = (alt: number) => ({ at: slope({ alt }) });
/** A closed layer from about 1,600 to 2,200 m. */
const layer = noon({ wet: [[1700, 2100]], cover: cover(0.9) });

describe('a cloud layer', () => {
  it.each([
    ['inside', 1780, 'no in-cloud'],
    ['right under it', 1560, 'care cloud-close'],
    ['well under it', 1300, 'ok'],
    ['over it', 2600, 'care over-cloud']
  ])('%s', (_name, alt, said) => {
    expect(say(layer, at(alt))).toBe(said);
  });
  it('is a care if it is broken, and ignored with a few clouds', () => {
    const inside = (share: number): string => say(noon({ wet: [[1700, 2100]], cover: cover(share) }), at(1780));
    expect([inside(0.45), inside(0.3), inside(0.2)]).toEqual(['care in-cloud', 'care in-cloud', 'ok']);
  });
  it('is checked together with all others', () => {
    const more = (wet: readonly (readonly [number, number])[], change: Partial<Hour> = {}): string =>
      say(noon({ wet, cover: cover(0.9, 0.9), ...change }), at(1780));
    /* cloud in the valley does not hide the layer at launch, nor a high layer the base of the cumulus */
    expect(
      more([
        [1200, 1400],
        [1700, 2100]
      ])
    ).toBe('no in-cloud');
    expect(more([[5000, 6000]], { lift: cumulus(1650) })).toBe('no in-cloud');
    expect(more([[5000, 6000]], { lift: cumulus(1830) })).toBe('care cloud-close');
  });
  it('on the ground counts as cloud below a covered sky, and is ignored below a clear one', () => {
    const damp = (share: number): Hour => noon({ wet: [[1040, 1500]], temp: 14, dew: 12.4, cover: cover(share) });
    expect(say(damp(1), at(1300))).toBe('no in-cloud');
    expect(say(damp(0.2), at(1300))).toBe('ok');
  });
});
it('fog is cloud up to its top', () => {
  const foggy = noon({ sight: 100 });
  const top = read(foggy).fog!;
  expect(top).toBeGreaterThan(GROUND);
  expect([top - 10, top + 10].map(alt => cloudCheck(read(foggy), alt, 0).reason)).toEqual(['in-cloud', 'over-cloud']);
});
describe('cumulus', () => {
  it.each([
    ['above', 2600, 'ok'],
    ['close above', 1900, 'care cloud-close'],
    ['below', 1650, 'no in-cloud'],
    ['far below, near the ground of the model', 1080, 'no in-cloud']
  ])('with their base %s', (_name, base, said) => {
    expect(say(noon({ lift: cumulus(base) }))).toBe(said);
  });
});
describe('low cloud without a known height', () => {
  const { levels } = noon();
  const dry = levels.map(level => ({ ...level, temp: null, dew: null }));
  it('is a care, qualified without a humidity profile and solid with one', () => {
    expect(say(noon({ cover: cover(0.9), levels: dry }))).toBe('care? low-cloud');
    expect(say(noon({ cover: cover(0.9) }))).toBe('care low-cloud');
    expect(say(noon({ risks: { ...QUIET, lowCloud: true }, levels: dry }))).toBe('care? low-cloud');
    expect(say(noon({ risks: { ...QUIET, lowCloud: true } }))).toBe('care low-cloud');
    expect(say(noon({ cover: cover(0.9), levels: dry, storm: 2 }))).toBe('no storm');
    expect(say(noon({ levels: dry }))).toBe('ok');
    expect(callText({ verdict: 'care', reason: 'low-cloud', soft: true })).toBe('Marginal, Low cloud, incomplete');
  });
  it('leaves the call open if there is little of it, or if only the total cover is known', () => {
    expect(say(noon({ cover: cover(0.4) }))).toBe('ok? cloud-unchecked');
    for (const share of [0.4, 0.9])
      expect(say(noon({ cover: { ...cover(share), low: null } })), `${share}`).toBe('ok? cloud-unchecked');
  });
  it('is explained by cumulus, but not by a layer far above', () => {
    const heaps = { lift: cumulus(2600) };
    expect(say(noon({ cover: cover(0.9), ...heaps }))).toBe('ok');
    expect(say(noon({ cover: cover(0.9, 0.9), wet: [[5000, 6000]] }))).toBe('care low-cloud');
    /* without humidity there can be more cloud than the cumulus */
    expect(say(noon({ cover: cover(0.4), levels: dry, ...heaps }))).toBe('ok');
    expect(say(noon({ cover: cover(0.9), levels: dry, ...heaps }))).toBe('care? low-cloud');
    expect(say(noon({ cover: { ...cover(0.9), low: null }, levels: dry, ...heaps }))).toBe('ok? cloud-unchecked');
  });
  it('is possible below spreading cumulus if the humidity is not known', () => {
    const spreading = { lift: { ...cumulus(2600), clouds: 'spread' } } as const;
    expect([say(noon(spreading)), say(noon({ ...spreading, levels: dry }))]).toEqual(['ok', 'ok? cloud-unchecked']);
  });
  it('counts for a launch at its height', () => {
    const middle = noon({ cover: cover(0, 0.9) });
    expect([say(middle, at(3500)), say(middle)]).toEqual(['care low-cloud', 'ok']);
  });
  it('can be middle cloud if the forecast has only the total cover for it', () => {
    const said = (change: Partial<Hour['cover']>, own: Partial<Hour> = {}) => {
      const hour = noon({ cover: { ...cover(0, 0.9), mid: null, ...change }, levels: dry, ...own });
      return [say(hour, at(3500)), say(hour)];
    };
    expect(said({})).toEqual(['ok? cloud-unchecked', 'ok']);
    /* little cloud, cloud that is low, and high cloud above dry air */
    expect(said({ all: 0.2 })).toEqual(['ok', 'ok']);
    expect(read(noon({ cover: { ...cover(0.9), mid: null }, levels: dry })).unplaced).toHaveLength(1);
    expect(said({ high: null }, { levels })).toEqual(['ok', 'ok']);
  });
});
describe('cloud that the forecast does not tell', () => {
  const lift = noon().lift;
  it('leaves the call open: the kind of the cumulus', () => {
    expect(say(noon({ lift: { ...lift, clouds: null } }))).toBe('ok? cloud-unchecked');
    /* cumulus can spread also where the thermals are too weak to climb */
    expect(say(noon({ lift: { ...lift, clouds: null, climb: 0 } }))).toBe('ok? cloud-unchecked');
    expect(say(noon({ lift: { ...lift, clouds: 'none', climb: 0 } }))).toBe('ok');
  });
  it('leaves the call open: the middle cloud, for a launch at its height', () => {
    const high = { at: slope({ alt: 3500 }) };
    const unknown = { all: null, low: 0, mid: null, high: null };
    expect([say(noon({ cover: unknown }), high), say(noon({ cover: unknown }))]).toEqual(['ok? cloud-unchecked', 'ok']);
    expect(say(noon({ cover: { ...unknown, all: 0 } }), high)).toBe('ok');
  });
});
it('returns the height that decided', () => {
  const heightAt = (hour: Hour, alt: number): number | undefined => cloudCheck(read(hour), alt, 150).value;
  expect(heightAt(noon({ lift: cumulus(2600) }), 1780)).toBe(2600);
  expect(heightAt(layer, 2600)).toBeCloseTo(facts(layer, slope()).deck!.hi);
  expect(heightAt(noon({ wet: [[5000, 6000]], cover: cover(0.1, 0.9), lift: cumulus(1650) }), 1780)).toBe(1650);
  expect(heightAt(noon(), 1780)).toBeUndefined();
});
