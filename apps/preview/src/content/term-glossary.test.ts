import { describe, expect, it } from 'vitest';
import { TERMS, type TermKey } from './term-glossary';

describe('term-glossary', () => {
  it('defines a concise plain-language entry in a known group for every term', () => {
    const groups = new Set(['Lift & sky', 'Wind & height', 'Overlays & weather', 'Charts, models & route']);
    const seenGroups = new Set<string>();
    const keys = Object.keys(TERMS) as TermKey[];
    expect(keys.length).toBeGreaterThanOrEqual(25);
    for (const key of keys) {
      const entry = TERMS[key];
      expect(entry.label.trim().length).toBeGreaterThan(0);
      expect(entry.plain.trim().length).toBeGreaterThan(15);
      expect(entry.plain.length).toBeLessThanOrEqual(160);
      expect(groups.has(entry.group)).toBe(true);
      seenGroups.add(entry.group);
    }
    expect(seenGroups).toEqual(groups);
  });

  it('includes core beginner-confusing terms', () => {
    expect(TERMS['dry-top'].plain.toLowerCase()).toContain('thermal');
    expect(TERMS['peak-net'].plain.toLowerCase()).toContain('climb');
    expect(TERMS.sheared.plain.toLowerCase()).toContain('wind');
    expect(TERMS.lee.plain.toLowerCase()).toContain('rotor');
    expect(TERMS.cape.plain.toLowerCase()).toContain('storm');
  });
});
