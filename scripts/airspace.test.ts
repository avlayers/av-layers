import { describe, expect, it } from 'vitest';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { airspaceIndex, build, diff, normalise, shrinkGuard, tiles, type OpenAipAirspace } from './airspace';

const FT = (value: number, datum = 1) => ({ value, unit: 1, referenceDatum: datum });
const FL = (value: number) => ({ value, unit: 6, referenceDatum: 2 });

function record(overrides: Partial<OpenAipAirspace> = {}): OpenAipAirspace {
  return { _id: 'a1', name: 'ANNECY CTR', country: 'FR', type: 4, icaoClass: 3, lowerLimit: FT(0, 0), upperLimit: FT(4000), ...overrides };
}

/** A square `km` on a side centred on (lon, lat). */
function square(lon: number, lat: number, km: number) {
  const dy = km / 2 / 111.195, dx = dy / Math.cos(lat * Math.PI / 180);
  return { type: 'Polygon' as const, coordinates: [[[lon - dx, lat - dy], [lon + dx, lat - dy], [lon + dx, lat + dy], [lon - dx, lat + dy], [lon - dx, lat - dy]] as [number, number][]] };
}

describe('normalise', () => {
  it('keeps a CTR with its tile properties and an inset label line', () => {
    const outcome = normalise(record(), square(6.1, 45.9, 20));
    if (!('kept' in outcome)) throw new Error(JSON.stringify(outcome));
    expect(outcome.kept).toHaveLength(1);
    expect(outcome.kept[0]!.properties).toEqual({ id: 'a1', k: 'ctl', c: 'D', s: 'CTR ANNECY', n: 'ANNECY CTR', f: '0 ft GND', t: '4000 ft MSL', lo: 0, r: 10_000 });
    expect(outcome.labels).toHaveLength(1);
    expect(outcome.labels[0]!.geometry).toMatchObject({ type: 'LineString' });
    expect(outcome.labels[0]!.properties).toEqual({ k: 'ctl', lab: 'SFC–4000ft', lo: 0, pri: 100_000 });
  });

  it('labels a small area at its centre', () => {
    const outcome = normalise(record({ type: 1, name: 'R185', icaoClass: 8, upperLimit: FT(6000) }), square(6.4, 45.9, 1));
    if (!('kept' in outcome)) throw new Error(JSON.stringify(outcome));
    expect(outcome.labels).toEqual([{ type: 'Feature', geometry: { type: 'Point', coordinates: [6.4, 45.9] }, properties: { k: 'nogo', lab: 'SFC–6000ft', lo: 0, pri: 0 } }]);
  });

  it('moves a point label onto a launch inside the area under it, text above the icon', () => {
    const r185 = record({ type: 1, name: 'R185', icaoClass: 8, upperLimit: FT(6000) });
    const inside = normalise(r185, square(6.4, 45.9, 1), [{ lon: 6.401, lat: 45.9005 }]);
    if (!('kept' in inside)) throw new Error(JSON.stringify(inside));
    expect(inside.labels[0]).toMatchObject({ geometry: { coordinates: [6.401, 45.9005] }, properties: { up: 1 } });
    const outside = normalise(r185, square(6.4, 45.9, 1), [{ lon: 6.408, lat: 45.9 }]);
    expect('kept' in outside && outside.labels[0]!.geometry.coordinates).toEqual([6.4, 45.9]);
  });

  it('keeps a record whose whole area is tiny, but drops slivers beside a larger part', () => {
    expect(normalise(record({ type: 1, icaoClass: 8 }), square(6.4, 45.9, 0.05))).toHaveProperty('kept');
    const two = { type: 'MultiPolygon' as const, coordinates: [square(6.1, 45.9, 20).coordinates, square(7, 45.9, 0.05).coordinates] };
    const outcome = normalise(record(), two);
    expect('kept' in outcome && outcome.kept).toHaveLength(1);
  });

  it('drops by rule and rejects bad data with a reason', () => {
    expect(normalise(record({ type: 7, icaoClass: 4 }), square(6, 46, 20))).toEqual({ dropped: 'type 7 class E' });
    expect(normalise(record({ lowerLimit: FT(4000), upperLimit: FT(4000) }), square(6, 46, 20))).toEqual({ rejected: 'floor 4000 ft MSL at or above ceiling 4000 ft MSL' });
    expect(normalise(record({ type: 10, icaoClass: 8 }), square(6, 46, 20))).toEqual({ dropped: 'type 10 class -' });
    expect(normalise(record({ type: 99 }), square(6, 46, 20))).toEqual({ rejected: 'unknown OpenAIP airspace type 99' });
    expect(normalise(record({ lowerLimit: FT(5000), upperLimit: FT(4000) }), square(6, 46, 20))).toEqual({ rejected: 'floor 5000 ft MSL at or above ceiling 4000 ft MSL' });
    expect(normalise(record({ lowerLimit: FL(999) }), square(6, 46, 20))).toEqual({ rejected: 'floor UNL' });
    const bowTie = { type: 'Polygon' as const, coordinates: [[[6, 46], [6.2, 46.2], [6.2, 46], [6, 46.2], [6, 46]]] as [number, number][][] };
    expect(normalise(record(), bowTie)).toEqual({ rejected: 'invalid geometry' });
  });

  it('keeps GLIDING and free-flight areas as notice, MTR as danger, and preserves restriction precedence over activity 5', () => {
    const gliding = normalise(record({ type: 21, icaoClass: 8, name: 'OMARAMA WAVE BOX', lowerLimit: FT(9500), upperLimit: FL(245) }), square(170, -44.5, 20));
    if (!('kept' in gliding)) throw new Error(JSON.stringify(gliding));
    expect(gliding.kept[0]!.properties).toMatchObject({ k: 'notice', s: 'OMARAMA WAVE BOX' });
    expect(gliding.labels).toEqual([]);

    const freeFlight = normalise(record({ type: 28, icaoClass: 8, activity: 5, name: 'PARAGLIDING SECTOR' }), square(6, 46, 20));
    if (!('kept' in freeFlight)) throw new Error(JSON.stringify(freeFlight));
    expect(freeFlight.kept[0]!.properties).toMatchObject({ k: 'notice', s: 'PARAGLIDING SECTOR' });
    expect(freeFlight.labels).toEqual([]);

    const mtr = normalise(record({ type: 16, icaoClass: 8, name: 'VR-1754 MTR' }), square(-78.5, 38.5, 20));
    if (!('kept' in mtr)) throw new Error(JSON.stringify(mtr));
    expect(mtr.kept[0]!.properties).toMatchObject({ k: 'danger', s: 'MTR VR-1754' });
    expect(mtr.labels).toHaveLength(1);

    // P1 guardrail: restricted/prohibited/controlled zones tagged with activity=5 are never dropped or downgraded.
    const restrictedFreeFlight = normalise(record({ type: 1, icaoClass: 8, activity: 5, name: 'R45' }), square(6, 46, 20));
    if (!('kept' in restrictedFreeFlight)) throw new Error(JSON.stringify(restrictedFreeFlight));
    expect(restrictedFreeFlight.kept[0]!.properties).toMatchObject({ k: 'nogo', s: 'R45' });
    expect(restrictedFreeFlight.labels).toHaveLength(1);
  });

  it('reads a zero ceiling over a surface floor as unlimited', () => {
    const outcome = normalise(record({ type: 2, icaoClass: 8, upperLimit: FT(0, 0) }), square(6, 46, 20));
    expect('kept' in outcome && outcome.kept[0]!.properties.t).toBe('UNL');
  });

  it('keeps an FL floor over a feet ceiling, which only the day can order', () => {
    expect(normalise(record({ type: 7, lowerLimit: FL(65), upperLimit: FT(6500) }), square(6, 46, 20))).toHaveProperty('kept');
  });

  it('reconciles NZ type 0 CFZ and MBZ records while preserving NZ Class C zones', () => {
    const nz = (overrides: Partial<OpenAipAirspace>) => normalise(record({ country: 'NZ', type: 0, ...overrides }), square(168.439, -44.721, 20));
    expect(nz({ _id: 'cfz1', icaoClass: 1, name: 'NZC776 QUEENSTOWN CFZ', lowerLimit: FT(0, 0), upperLimit: FT(6500) })).toEqual({ dropped: 'NZ CFZ' });
    expect(nz({ _id: 'cfz2', icaoClass: 1, name: '  NZC776  QUEENSTOWN CFZ ', lowerLimit: FT(0, 0), upperLimit: FT(6500) })).toEqual({ dropped: 'NZ CFZ' });
    const mbz = nz({ _id: 'mbz1', icaoClass: 0, name: '  NZB978 WANAKA MBZ', lowerLimit: FT(0, 0), upperLimit: FT(4500) });
    if (!('kept' in mbz)) throw new Error(JSON.stringify(mbz));
    expect(mbz.kept[0]!.properties).toMatchObject({ k: 'radio', c: 'G', e: 6, s: 'NZB978 WANAKA MBZ', n: 'NZB978 WANAKA MBZ' });
    expect(mbz.labels[0]!.properties).toMatchObject({ k: 'radio', pri: 100_000 });
    for (const name of ['NZA742 QUEENSTOWN CTA C', 'NZA756 QUEENSTOWN CTR C', 'NZA142 & NZB275 BY DAY']) {
      const preserved = nz({ _id: name, icaoClass: 2, name, lowerLimit: FT(6500), upperLimit: FT(9500) });
      if (!('kept' in preserved)) throw new Error(JSON.stringify(preserved));
      expect(preserved.kept[0]!.properties).toMatchObject({ k: 'ctl', c: 'C', n: name });
      expect(preserved.kept[0]!.properties.e).toBeUndefined();
    }
  });

  it('unwraps a ring across the antimeridian', () => {
    const ring: [number, number][] = [[179.9, -17], [-179.9, -17], [-179.9, -16.9], [179.9, -16.9], [179.9, -17]];
    const outcome = normalise(record(), { type: 'Polygon', coordinates: [ring] });
    if (!('kept' in outcome)) throw new Error(JSON.stringify(outcome));
    const lons = outcome.kept[0]!.geometry.coordinates[0]!.map(point => point[0]);
    expect(Math.max(...lons) - Math.min(...lons)).toBeCloseTo(0.2, 3);
  });
});

describe('build', () => {
  const ctr = { record: record(), geometry: square(6.1, 45.9, 20) };

  it('dedupes border copies by id and by content, and counts per country', () => {
    const copy = { record: record({ _id: 'b2', country: 'CH' }), geometry: square(6.1, 45.9, 20) };
    const other = { record: record({ _id: 'c3', country: 'CH', name: 'GENEVA CTR' }), geometry: square(6.2, 46.2, 20) };
    const result = build([ctr, ctr, copy, other]);
    expect(result.areas.map(area => area.properties.id)).toEqual(['a1', 'c3']);
    expect(result.counts).toEqual({ CH: 1, FR: 1 });
  });

  it('keeps a controlled area whose dropped or rejected twin sorts first, in either id order', () => {
    for (const [g, d] of [['a0', 'a1'], ['a1', 'a0']]) {
      const classG = { record: record({ _id: g, type: 26, icaoClass: 6 }), geometry: square(6.1, 45.9, 20) };
      const classD = { record: record({ _id: d, type: 26 }), geometry: square(6.1, 45.9, 20) };
      const result = build([classG, classD]);
      expect(result.areas.map(area => [area.properties.id, area.properties.c])).toEqual([[d, 'D']]);
      // Controlled sorts ahead of dropped, so the dropped twin is always skipped as a copy in either id order.
      expect(result.dropped).toEqual({});
    }
    const classGOther = { record: record({ _id: 'a0', type: 0, icaoClass: 6, name: 'R1' }), geometry: square(6.4, 45.9, 2) };
    const classCOther = { record: record({ _id: 'a1', type: 0, icaoClass: 2, name: 'R1' }), geometry: square(6.4, 45.9, 2) };
    expect(build([classGOther, classCOther]).areas.map(area => area.properties.id)).toEqual(['a1']);
    // A notice free-flight twin whose id sorts first must not hide a danger or controlled twin sharing its geometry.
    for (const [noticeId, limitingId] of [['a0', 'a1'], ['a1', 'a0']]) {
      const freeFlightSporting = { record: record({ _id: noticeId, type: 28, icaoClass: 8, activity: 5, name: 'SPORT' }), geometry: square(6.4, 45.9, 2) };
      const parachuteSporting = { record: record({ _id: limitingId, type: 28, icaoClass: 8, activity: 1, name: 'SPORT' }), geometry: square(6.4, 45.9, 2) };
      expect(build([freeFlightSporting, parachuteSporting]).areas.map(a => [a.properties.id, a.properties.k])).toEqual([[limitingId, 'danger']]);
      const freeFlightClassG = { record: record({ _id: noticeId, type: 0, icaoClass: 6, activity: 5, name: 'ZONE' }), geometry: square(6.4, 45.9, 2) };
      const controlledClassC = { record: record({ _id: limitingId, type: 0, icaoClass: 2, name: 'ZONE' }), geometry: square(6.4, 45.9, 2) };
      expect(build([freeFlightClassG, controlledClassC]).areas.map(a => [a.properties.id, a.properties.k])).toEqual([[limitingId, 'ctl']]);
    }
    // A twin with a class the build can't read is no loss once the other copy is kept, and is reported once otherwise.
    const bad = (id: string) => ({ record: record({ _id: id, icaoClass: 42 }), geometry: square(6.1, 45.9, 20) });
    expect(build([bad('a0'), { ...ctr }]).rejected).toEqual([]);
    expect(build([bad('a0'), bad('a2')]).rejected.map(item => item.id)).toEqual(['a0']);
    // A rejected twin is reported whether or not a dropped twin sorts first.
    const classG = (id: string) => ({ record: record({ _id: id, type: 26, icaoClass: 6 }), geometry: square(6.1, 45.9, 20) });
    const badCta = (id: string) => ({ record: record({ _id: id, type: 26, icaoClass: 42 }), geometry: square(6.1, 45.9, 20) });
    expect(build([classG('a0'), badCta('a1')]).rejected.map(item => item.id)).toEqual(['a1']);
    expect(build([badCta('a0'), classG('a1')]).rejected.map(item => item.id)).toEqual(['a0']);
  });

  it('drops a FIR or UIR filed as other airspace, but not a name that only contains FIR', () => {
    const other = (name: string) => ({ record: record({ type: 0, icaoClass: 0, name, country: 'LK' }), geometry: square(80.7, 7.9, 20) });
    const result = build([other('COLOMBO FIR')]);
    expect(result.areas).toEqual([]);
    expect(result.dropped).toEqual({ 'type 0 FIR/UIR': 1 });
    expect(build([other('BRINDISI UIR')]).areas).toEqual([]);
    expect(build([other('COLOMBO FIR ')]).areas).toEqual([]);
    expect(build([other('FIRENZE')]).areas).toHaveLength(1);
    expect(build([other('X FIR CTA')]).areas).toHaveLength(1);
  });

  it('writes the same output for the same input in any order', () => {
    const other = { record: record({ _id: 'c3', name: 'GENEVA CTR' }), geometry: square(6.2, 46.2, 20) };
    expect(JSON.stringify(build([other, ctr]))).toBe(JSON.stringify(build([ctr, other])));
  });
});

describe('shrinkGuard', () => {
  it('passes growth and small changes', () => {
    expect(shrinkGuard({ FR: 100, CH: 50 }, { FR: 97, CH: 50, GB: 10 })).toEqual([]);
  });

  it('fails a large total drop and a large country drop or loss', () => {
    expect(shrinkGuard({ FR: 100, CH: 50 }, { FR: 100, CH: 39 })).toEqual(['total 150 → 139', 'CH 50 → 39']);
    expect(shrinkGuard({ FR: 1000, CH: 50 }, { FR: 1000 })).toEqual(['CH 50 → 0']);
  });

  it('lets a small country lose airspace', () => {
    expect(shrinkGuard({ FR: 1000, LI: 2 }, { FR: 1000 })).toEqual([]);
  });

  it('fails when a country export the previous build read is gone, however small', () => {
    expect(shrinkGuard({ FR: 1000, LK: 19 }, { FR: 1000 }, { before: ['fr', 'lk'], now: ['fr'] })).toEqual(['lk export missing']);
    expect(shrinkGuard({ FR: 1000, LK: 19 }, { FR: 1000, LK: 18 }, { before: ['fr', 'lk'], now: ['fr', 'lk', 'mv'] })).toEqual([]);
  });
});

describe('tiles', () => {
  it('writes both layers into the z7 tile and keeps a tiny R area', () => {
    const result = build([
      { record: record(), geometry: square(6.1, 45.9, 20) },
      { record: record({ _id: 'r1', type: 1, icaoClass: 8, name: 'R TINY' }), geometry: square(6.3, 45.95, 0.02) }
    ]);
    const out = tiles(result.areas, result.labels);
    expect([...out.keys()]).toEqual(['66/45']);
    const tile = new VectorTile(new PbfReader(out.get('66/45')!));
    expect(tile.layers.area!.length).toBe(2);
    expect(tile.layers.area!.extent).toBe(8192);
    expect(tile.layers.label!.length).toBe(2);
    const props = [tile.layers.area!.feature(0).properties, tile.layers.area!.feature(1).properties];
    expect(props).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'a1', k: 'ctl', s: 'CTR ANNECY', f: '0 ft GND', lo: 0 }),
      expect.objectContaining({ id: 'r1', k: 'nogo', s: 'R TINY' })
    ]));
  });
});

describe('diff', () => {
  it('names added, changed and removed airspaces', () => {
    const before = airspaceIndex(build([{ record: record(), geometry: square(6.1, 45.9, 20) }, { record: record({ _id: 'b2', name: 'OLD CTR' }), geometry: square(7, 46, 20) }]).areas);
    const after = airspaceIndex(build([{ record: record({ upperLimit: FT(4500) }), geometry: square(6.1, 45.9, 20) }, { record: record({ _id: 'c3', name: 'NEW CTR' }), geometry: square(8, 46, 20) }]).areas);
    expect(diff(before, after).replace(/ \| [0-9a-f]{8}/g, '').split('\n')).toEqual([
      '~ ctl D | CTR ANNECY | 0 ft GND – 4000 ft MSL → ctl D | CTR ANNECY | 0 ft GND – 4500 ft MSL',
      '+ ctl D | CTR NEW | 0 ft GND – 4000 ft MSL',
      '- ctl D | CTR OLD | 0 ft GND – 4000 ft MSL'
    ]);
    const moved = airspaceIndex(build([{ record: record(), geometry: square(6.2, 45.9, 20) }]).areas);
    const was = airspaceIndex(build([{ record: record(), geometry: square(6.1, 45.9, 20) }]).areas);
    expect(diff(was, moved)).toMatch(/^~ /);
    expect(diff(after, after)).toBe('No changes');
  });
});
