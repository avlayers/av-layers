import { describe, expect, it } from 'vitest';
import {
  tileKey,
  airspaceKind, airspaceLimit, boxText, ceilingHighM, floorLowM, floorText, icaoClass, labelPriority, limitKey, limitText, parseLimitKey, shortName, tagText
} from './airspace-format';

/** Height of a pressure level in a column with surface pressure `p0` hPa and ISA + `dt` °C at every level (hypsometric, layer by layer). */
function trueHeightM(fl: number, p0: number, dt: number): number {
  const isaT = (z: number) => 288.15 - 0.0065 * Math.min(z, 11_000) + dt;
  const target = 1013.25 * (1 - 0.0065 * fl * 30.48 / 288.15) ** 5.25588;
  let z = 0;
  let p = p0;
  while (p > target) {
    const next = Math.max(target, p - 1);
    z += 287.053 * isaT(z) / 9.80665 * Math.log(p / next);
    p = next;
  }
  return z;
}

describe('airspaceKind', () => {
  it('knows every OpenAIP type 0–36', () => {
    for (let type = 0; type <= 36; type++) expect(() => airspaceKind(type, '')).not.toThrow();
  });

  it.each([
    [4, 'E', 'ctl'], [4, '', 'ctl'], [13, 'G', 'ctl'], [36, '', 'ctl'],
    [7, 'D', 'ctl'], [7, 'E', 'drop'], [7, 'G', 'drop'], [7, '', 'ctl'], [0, 'C', 'ctl'], [0, 'E', 'drop'], [0, '', 'danger'], [26, 'C', 'ctl'], [15, 'A', 'ctl'], [34, 'B', 'ctl'],
    [5, '', 'radio'], [6, 'E', 'radio'], [20, '', 'radio'], [23, '', 'radio'], [24, '', 'radio'],
    [1, '', 'nogo'], [3, '', 'nogo'], [31, '', 'nogo'], [8, '', 'nogo'], [9, '', 'nogo'], [19, '', 'nogo'], [29, '', 'nogo'],
    [2, '', 'danger'], [16, '', 'danger'], [17, '', 'danger'], [18, '', 'danger'], [25, '', 'danger'], [28, '', 'danger'],
    [14, '', 'notice'], [21, '', 'notice'],
    [10, '', 'drop'], [11, '', 'drop'], [12, '', 'drop'], [22, '', 'drop'],
    [27, '', 'drop'], [30, '', 'danger'], [32, '', 'drop'], [33, '', 'drop']
  ] as const)('type %i class %j → %s', (type, cls, kind) => {
    expect(airspaceKind(type, cls)).toBe(kind);
  });

  it('maps free-flight activity to non-limiting notice while preserving restriction precedence', () => {
    // Sporting, uncontrolled, and unclassified other free-flight areas draw as non-limiting notice.
    expect(airspaceKind(28, '', 5)).toBe('notice');
    expect(airspaceKind(28, '', 1)).toBe('danger');
    expect(airspaceKind(0, 'G', 5)).toBe('notice');
    expect(airspaceKind(0, '', 5)).toBe('notice');
    expect(airspaceKind(7, 'E', 5)).toBe('notice');
    expect(airspaceKind(26, 'G', 5)).toBe('notice');
    expect(airspaceKind(21, '', 5)).toBe('notice');
    // Restriction rules (nogo, ctl, radio, danger) take precedence over activity 5.
    expect(airspaceKind(1, '', 5)).toBe('nogo');
    expect(airspaceKind(3, '', 5)).toBe('nogo');
    expect(airspaceKind(2, '', 5)).toBe('danger');
    expect(airspaceKind(4, 'D', 5)).toBe('ctl');
    expect(airspaceKind(5, '', 5)).toBe('radio');
    expect(airspaceKind(7, 'C', 5)).toBe('ctl');
    expect(airspaceKind(0, 'C', 5)).toBe('ctl');
    expect(airspaceKind(16, '', 5)).toBe('danger');
    // Structural FIR/UIR/FIS types stay dropped even with activity 5.
    expect(airspaceKind(10, '', 5)).toBe('drop');
  });

  it('fails on codes it does not know', () => {
    expect(() => airspaceKind(37, '')).toThrow(/type 37/);
    expect(() => icaoClass(7)).toThrow(/icaoClass 7/);
    expect(icaoClass(3)).toBe('D');
    expect(icaoClass(8)).toBe('');
  });
});

describe('airspaceLimit', () => {
  it('normalises each unit and datum', () => {
    expect(airspaceLimit({ value: 0, unit: 1, referenceDatum: 0 })).toEqual({ v: 0, u: 'ft', d: 'GND' });
    expect(airspaceLimit({ value: 4000, unit: 1, referenceDatum: 1 })).toEqual({ v: 4000, u: 'ft', d: 'MSL' });
    expect(airspaceLimit({ value: 300, unit: 0, referenceDatum: 0 })).toEqual({ v: 300, u: 'm', d: 'GND' });
    expect(airspaceLimit({ value: 95, unit: 6, referenceDatum: 2 })).toEqual({ v: 95, u: 'FL', d: 'STD' });
    expect(airspaceLimit({ value: 999, unit: 6, referenceDatum: 2 })).toEqual({ u: 'UNL' });
  });

  it('reads a flight level filed on another datum, and feet on the standard datum, as a flight level', () => {
    expect(airspaceLimit({ value: 195, unit: 6, referenceDatum: 1 })).toEqual({ v: 195, u: 'FL', d: 'STD' });
    expect(airspaceLimit({ value: 10000, unit: 1, referenceDatum: 2 })).toEqual({ v: 100, u: 'FL', d: 'STD' });
  });

  it('rejects unknown codes and bad values', () => {
    expect(() => airspaceLimit({ value: 1, unit: 3, referenceDatum: 1 })).toThrow(/unit 3/);
    expect(() => airspaceLimit({ value: 1, unit: 1, referenceDatum: 5 })).toThrow(/datum 5/);
    expect(() => airspaceLimit({ value: -1, unit: 1, referenceDatum: 1 })).toThrow(/bad limit/);
  });
});

describe('conservative heights', () => {
  it('keeps FL30–FL245 floors at or below their height at 960 hPa, ISA −20 °C', () => {
    for (let fl = 30; fl <= 245; fl += 5) {
      expect(floorLowM({ v: fl, u: 'FL', d: 'STD' })).toBeLessThanOrEqual(trueHeightM(fl, 960, -20));
    }
    expect(Math.round(floorLowM({ v: 115, u: 'FL', d: 'STD' }))).toBe(2802);
    expect(Math.round(floorLowM({ v: 140, u: 'FL', d: 'STD' }))).toBe(3503);
  });

  it('keeps FL30–FL245 ceilings at or above their height at 1040 hPa, ISA +20 °C', () => {
    for (let fl = 30; fl <= 245; fl += 5) {
      expect(ceilingHighM({ v: fl, u: 'FL', d: 'STD' }, 0)).toBeGreaterThanOrEqual(trueHeightM(fl, 1040, 20));
    }
    expect(Math.round(ceilingHighM({ v: 75, u: 'FL', d: 'STD' }, 0))).toBe(2793);
  });

  it('stands AGL ceilings on the highest ground and leaves MSL ones alone', () => {
    expect(ceilingHighM({ v: 1000, u: 'ft', d: 'GND' }, 900)).toBeCloseTo(1204.8);
    expect(ceilingHighM({ v: 1000, u: 'ft', d: 'MSL' }, 900)).toBeCloseTo(304.8);
    expect(ceilingHighM({ u: 'UNL' }, 900)).toBe(Infinity);
  });

  it('counts AGL floors from sea level', () => {
    expect(floorLowM({ v: 1000, u: 'ft', d: 'GND' })).toBeCloseTo(304.8);
    expect(floorLowM({ u: 'UNL' })).toBe(Infinity);
  });
});

describe('text', () => {
  it('writes limits as published', () => {
    expect(limitText({ v: 0, u: 'ft', d: 'GND' })).toBe('SFC');
    expect(limitText({ v: 0, u: 'ft', d: 'MSL' })).toBe('SFC');
    expect(limitText({ v: 3000, u: 'ft', d: 'MSL' })).toBe('3000ft');
    expect(limitText({ v: 1000, u: 'ft', d: 'GND' })).toBe('1000ft AGL');
    expect(limitText({ v: 95, u: 'FL', d: 'STD' })).toBe('FL95');
    expect(limitText({ u: 'UNL' })).toBe('UNL');
  });

  it('writes a chart box\'s limits with feet bare', () => {
    expect(boxText({ v: 4000, u: 'ft', d: 'MSL' })).toBe('4000');
    expect(boxText({ v: 1000, u: 'ft', d: 'GND' })).toBe('1000 AGL');
    expect(boxText({ v: 600, u: 'm', d: 'MSL' })).toBe('600m');
    expect(boxText({ v: 125, u: 'FL', d: 'STD' })).toBe('FL125');
    expect(boxText({ v: 0, u: 'ft', d: 'GND' })).toBe('SFC');
  });

  it('labels the floor, or SFC–ceiling from the ground', () => {
    expect(floorText({ v: 0, u: 'ft', d: 'GND' }, { v: 4000, u: 'ft', d: 'MSL' })).toBe('SFC–4000ft');
    expect(floorText({ v: 0, u: 'm', d: 'GND' }, { v: 300, u: 'm', d: 'GND' })).toBe('SFC–300m AGL');
    expect(floorText({ v: 95, u: 'FL', d: 'STD' }, { v: 195, u: 'FL', d: 'STD' })).toBe('FL95');
  });

  it('reads tile limit strings back, and tags short name, class and floor', () => {
    for (const limit of [{ v: 4000, u: 'ft', d: 'MSL' }, { v: 95, u: 'FL', d: 'STD' }, { v: 300, u: 'm', d: 'GND' }, { u: 'UNL' }] as const) {
      expect(parseLimitKey(limitKey(limit))).toEqual(limit);
    }
    expect(tagText('CTR ANNECY', 'D', { v: 0, u: 'ft', d: 'GND' }, { v: 4000, u: 'ft', d: 'MSL' })).toBe('CTR ANNECY D SFC–4000ft');
    expect(tagText('R 99', '', { v: 500, u: 'ft', d: 'GND' }, { v: 1000, u: 'ft', d: 'GND' })).toBe('R 99 500ft AGL');
  });

  it('puts no-go and caution labels first, then the lower floor', () => {
    expect(labelPriority('danger', 3000)).toBeLessThan(labelPriority('ctl', 0));
    expect(labelPriority('ctl', 900)).toBeLessThan(labelPriority('ctl', 1500));
  });

  it.each([
    [4, 'ANNECY CTR', 'CTR ANNECY'],
    [7, 'GENEVA TMA 2', 'TMA GENEVA 2'],
    [7, 'TMA GENEVE 2', 'TMA GENEVE 2'],
    [4, 'Annecy', 'CTR Annecy'],
    [1, 'LF-R 45 A', 'LF-R 45 A'],
    [1, 'R185', 'R185'],
    [2, 'EGD 064', 'EGD 064'],
    [1, 'EBR17B LIEGE', 'EBR17B LIEGE'],
    [5, 'TMZ/RMZ HORTA', 'TMZ/RMZ HORTA'],
    [2, 'D 064  BRAUNTON', 'D 064 BRAUNTON'],
    [13, 'CTR', 'ATZ CTR'],
    [4, 'CTR', 'CTR'],
    [28, 'PARC DES ECRINS', 'PARC DES ECRINS'],
    [17, 'ALERT A-211', 'A A-211']
  ] as const)('short name of type %i %j is %j', (type, name, short) => {
    expect(shortName(type, name)).toBe(short);
  });
});

it('numbers tiles for tiles.json by column, then row', () => {
  expect([tileKey(0, 0), tileKey(66, 45), tileKey(127, 127)]).toEqual([0, 66 * 128 + 45, 128 * 128 - 1]);
});
