// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createRouteCursor } from './route-section-cursor.ts';
import { mountRouteSection, routeSectionLayout, type RouteSectionColumn, type RouteSectionInput, type RouteSectionWind } from './route-section.ts';

const column = (atM: number, over: Partial<RouteSectionColumn> = {}): RouteSectionColumn => ({
  atM, groundM: 600, covered: true, liftMslM: 2200, thermalTopM: 2400, lclM: 2300, cloudBaseM: null, overdeveloped: false, lowCloud: false,
  noLift: false, night: false, liftAglM: null, climbMps: null, wStarMps: 2.5, windFromDeg: 270, windMps: 6, hazard: null, advisories: [],
  cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null, time: '13:00', surfaceTempC: 28, dewPointC: 12, ...over
});
const input = (columns: RouteSectionColumn[]): RouteSectionInput => ({
  width: 360, height: 220, lengthM: 40_000, columns, ground: columns.map(item => ({ atM: item.atM, m: item.groundM })),
  turnpoints: [{ atM: 0, time: '13:00' }, { atM: 40_000, time: '14:00' }], system: 'metric', southern: false
});
const setup = (columns = [column(0), column(20_000, { cloudBaseM: 1900, thermalTopM: 2600 }), column(40_000, { groundM: 900 })]) => {
  const data = input(columns), layout = routeSectionLayout(data);
  return { layout, cursor: createRouteCursor(null, data, layout) };
};

describe('route section cursor', () => {
  it('marks only the affected parent column and names its source on the cursor', () => {
    const host = document.createElement('div');
    const cursor = mountRouteSection(host, input([column(0), column(20_000, { parent: { label: 'RRFS Gusts', warning: true } }), column(40_000)]));
    const describeAt = (atM: number) => cursor.describe(cursor.near({ atM, heightM: 1100, snap: null })!);
    expect(describeAt(0)).not.toContain('RRFS');
    expect(describeAt(20_000)).toContain('RRFS Gusts');
    expect(describeAt(40_000)).not.toContain('RRFS');
    const hazardId = host.querySelector('pattern[id$="-hazard"]')?.id;
    expect(hazardId).toBeTruthy();
    expect(host.querySelectorAll(`[fill="url(#${hazardId})"]`)).toHaveLength(1);
  });
  it('names the hazard of the cursor column first on its tile and in the description', () => {
    const host = document.createElement('div');
    const cursor = mountRouteSection(host, input([
      column(0, { hazard: 'storm', hazardLabel: 'Storm', parent: { label: 'RRFS Gusts', warning: true } }),
      column(20_000, { hazard: 'hazard-data-missing', hazardLabel: 'Missing data' }), column(40_000)
    ]));
    const rows = () => [...host.querySelectorAll('[data-cursor-airspace] text')].map(node => node.textContent);
    const at = (atM: number) => cursor.near({ atM, heightM: 1100, snap: null })!;
    cursor.paint(at(0), false);
    expect(rows()).toEqual(['Storm', 'RRFS Gusts']);
    expect(host.querySelector('[data-cursor-airspace] > g')!.hasAttribute('data-nogo')).toBe(true);
    expect(cursor.describe(at(0))).toMatch(/, Storm, RRFS Gusts$/);
    cursor.paint(at(20_000), false);
    expect(rows()).toEqual(['Missing data']);
    expect(['data-nogo', 'data-unknown'].map(name => host.querySelector('[data-cursor-airspace] > g')!.hasAttribute(name))).toEqual([false, true]);
    expect(cursor.describe(at(20_000))).toMatch(/, Missing data$/);
    cursor.paint(at(40_000), false);
    expect(rows()).toEqual([]);
    expect(cursor.describe(at(40_000))).toMatch(/Climb [\d.]+ m\/s$/);
  });
  it('snaps to the top of lift near it and never reads below the ground', () => {
    const { layout, cursor } = setup();
    expect(cursor.pick(layout.x(0), layout.y(2200) + 6)).toMatchObject({ index: 0, heightM: 2200, snap: 'tol' });
    expect(cursor.pick(layout.x(40_000), layout.scale.bottom)).toMatchObject({ index: 2, heightM: 900, snap: 'ground' });
    const free = cursor.pick(layout.x(0), layout.y(1500))!;
    expect(free.snap).toBeNull();
    expect(free.heightM % 2).toBe(0);
  });

  it('steps through the levels up a column and keeps the level across', () => {
    const { cursor } = setup();
    let at = cursor.near({ atM: 20_000, heightM: 0, snap: 'ground' })!;
    at = cursor.step(at, 'up');
    expect(at.snap).toBe('base');
    at = cursor.step(at, 'up');
    expect(at.snap).toBe('tol');
    at = cursor.step(at, 'up');
    expect(at.snap).toBe('top');
    expect(cursor.step(at, 'right')).toMatchObject({ index: 2, snap: null });
    expect(cursor.step(cursor.near({ atM: 0, heightM: 0, snap: 'tol' })!, 'right')).toMatchObject({ index: 1, snap: 'tol' });
  });

  it('reads the time and the climb at a height', () => {
    const { cursor } = setup();
    const text = cursor.describe(cursor.near({ atM: 0, heightM: 1100, snap: null })!);
    expect(text).toContain('13:00');
    expect(text).toContain('Climb');
    expect(text).toMatch(/ above the highest ground, /);
    // A column with no arrival to give (timed `—`) leads with its height, not a dash.
    const { cursor: blind } = setup([column(0), column(20_000, { time: '—' }), column(40_000, { time: '—' })]);
    expect(blind.describe(blind.near({ atM: 20_000, heightM: 1100, snap: null })!)).toMatch(/^[\d,]+ m above/);
  });

  it('reports a column beyond the wind cutoff as not reached', () => {
    const data = { ...input([column(0), column(20_000, { time: undefined }), column(40_000, { time: undefined })]), unreachedAtM: 10_000 };
    const cursor = createRouteCursor(null, data, routeSectionLayout(data));
    expect(cursor.describe(cursor.near({ atM: 40_000, heightM: 1100, snap: null })!)).toMatch(/^Not reached, /);
    expect(cursor.describe(cursor.near({ atM: 0, heightM: 1100, snap: null })!)).toMatch(/^13:00, /);
    // Inclusive mid-leg cutoff marks the column at unreachedAtM itself as not reached.
    const midLeg = { ...input([column(0), column(20_000, { time: undefined }), column(40_000, { time: undefined })]), unreachedAtM: 20_000, unreachedInclusive: true };
    const midCursor = createRouteCursor(null, midLeg, routeSectionLayout(midLeg));
    expect(midCursor.describe(midCursor.near({ atM: 20_000, heightM: 1100, snap: null })!)).toMatch(/^Not reached, /);
    expect(midCursor.describe(midCursor.near({ atM: 0, heightM: 1100, snap: null })!)).toMatch(/^13:00, /);
  });

  it('reads no made-up temperature, dew point or cloud cover, and no wind above what was read', () => {
    const columns = [column(0), column(20_000, { cloudBaseM: 1900, thermalTopM: 2600 }), column(40_000, { groundM: 900 })];
    const host = document.createElement('div'), cursor = mountRouteSection(host, input(columns));
    const tile = (selector: string) => host.querySelector(selector)?.textContent ?? '';
    const show = (atM: number, heightM: number) => cursor.paint(cursor.near({ atM, heightM, snap: null })!, false);
    // Inside the cumulus, with no cloud cover read: no temperature, no dew point, no 40 % default cover.
    show(20_000, 2200);
    expect(tile('[data-tile-temp]')).toBe('');
    expect(tile('[data-tile-dewpoint]')).toBe('');
    expect(tile('[data-tile-sky-code]')).toBe('');
    // The boundary-layer wind reads up to the top of lift, and not above it.
    show(0, 1500);
    expect(tile('[data-tile-wind-speed]')).not.toBe('—');
    show(0, 2900);
    expect(tile('[data-tile-wind-speed]')).toBe('—');
  });

  it('reads No thermal only where the model has no lift', () => {
    const none = { liftMslM: null, thermalTopM: null, lclM: null };
    const columns = [column(0, { ...none, noLift: true }), column(10_000, { ...none, covered: false }), column(20_000, { pending: true }),
      column(30_000, { wStarMps: null }), column(40_000, { wStarMps: 0 })];
    const host = document.createElement('div'), cursor = mountRouteSection(host, input(columns));
    const captionAt = (atM: number) => {
      cursor.paint(cursor.near({ atM, heightM: 1500, snap: 'tol' })!, false);
      return host.querySelector('[data-tile-climb-sub]')!.textContent;
    };
    expect([0, 10_000, 20_000, 30_000, 40_000].map(captionAt)).toEqual(['No thermal', '—', '—', '—', 'No thermal']);
  });

  it('reads only the reached column and interpolates inside its own profile', () => {
    const host = document.createElement('div');
    const winds: RouteSectionWind[] = [
      { atM: 0, heightM: 1500, fromDeg: 45, mps: 10 },
      { atM: 0, heightM: 1000, fromDeg: 315, mps: 10 }
    ];
    const columns = [
      column(0), column(20_000), column(30_000, { pending: true }),
      column(40_000, { windMps: null }), column(60_000, { covered: false }), column(70_000)
    ];
    const cursor = mountRouteSection(host, { ...input(columns), lengthM: 70_000, winds, unreachedAtM: 61_000 });
    const speed = (atM: number, heightM = 1250) => {
      cursor.paint(cursor.near({ atM, heightM, snap: null })!, true);
      return host.querySelector('[data-tile-wind-speed]')!.textContent;
    };
    expect(speed(0, 998)).toBe('—');
    expect(speed(0, 1000)).toBe('36 km/h');
    expect(speed(0)).toBe('25 km/h');
    expect(host.querySelector('[data-tile-wind-dir]')!.textContent).toBe('N');
    expect(speed(0, 1500)).toBe('36 km/h');
    expect(speed(0, 1502)).toBe('—');
    expect(speed(20_000)).toBe('22 km/h');
    for (const atM of [30_000, 40_000, 60_000, 70_000]) expect(speed(atM)).toBe('—');
  });

  it.each([NaN, Infinity])('keeps only MSL over unknown ground (%s), including a keyboard step down', groundM => {
    const host = document.createElement('div');
    const cursor = mountRouteSection(host, input([column(0), column(40_000, { groundM })]));
    const pick = cursor.step(cursor.near({ atM: 0, heightM: 1500, snap: null })!, 'right');
    for (const at of [pick, cursor.step(pick, 'down')]) {
      expect(at.snap).toBeNull();
      cursor.paint(at, false);
      expect(host.querySelector('[data-cursor-agl]')!.textContent).toBe('');
      expect(host.querySelector('[data-cursor-msl]')!.textContent).toContain('MSL');
      expect(cursor.describe(at)).toContain('MSL');
      expect(cursor.describe(at)).not.toMatch(/AGL|ground|NaN/i);
    }
  });

  it('withholds a nearby crest over a terrain gap and keeps the known touchdown', () => {
    const host = document.createElement('div');
    const columns = [column(0, { groundM: 900 }), column(400, { groundM: 900 }), column(40_000)];
    const cursor = mountRouteSection(host, {
      ...input(columns), ground: [{ atM: 0, m: 900 }, { atM: 1000, m: NaN }, { atM: 40_000, m: 600 }]
    });
    const gap = cursor.near({ atM: 400, heightM: 1500, snap: null })!;
    cursor.paint(gap, true);
    expect(host.querySelector('[data-cursor-agl]')!.textContent).toBe('');
    expect(cursor.describe(gap)).not.toContain('ground');
    expect(cursor.step(gap, 'down').snap).toBeNull();
    expect(cursor.step(cursor.step(gap, 'right'), 'down')).toMatchObject({ snap: 'ground', heightM: 600 });
  });

  it('keeps the scale near the lift when a cloud towers far above its base', () => {
    const tower = setup([column(0), column(20_000, { cloudBaseM: 1900, thermalTopM: 9000, overdeveloped: true }), column(40_000)]);
    expect(tower.layout.scale.topM).toBe(4000);
  });

  it('shows ? under the tile over airspace that failed to load, with the words in the description', () => {
    const host = document.createElement('div');
    const cursor = mountRouteSection(host, { ...input([column(0), column(20_000), column(40_000)]), airspaceUnknown: [[15_000, 25_000]] });
    const rows = () => [...host.querySelectorAll('[data-cursor-airspace] text')].map(node => node.textContent);
    cursor.paint(cursor.near({ atM: 20_000, heightM: 1500, snap: null })!, false);
    expect(rows()).toEqual(['?']);
    expect(cursor.describe(cursor.near({ atM: 20_000, heightM: 1500, snap: null })!)).toMatch(/, airspace didn't load$/);
    cursor.paint(cursor.near({ atM: 40_000, heightM: 1500, snap: null })!, false);
    expect(rows()).toEqual([]);
  });

  it('names the airspace over the cursor column under its tile, a zone between columns too, and hides it with the cursor', () => {
    const host = document.createElement('div');
    const columns = [column(0), column(20_000), column(40_000)];
    const airspace = [{ tag: 'R 99', kind: 'nogo' as const, boxed: true, fromM: 13_000, toM: 14_000, floorM: null, ceilingM: 2000 }];
    const cursor = mountRouteSection(host, { ...input(columns), airspace });
    const rows = () => [...host.querySelectorAll('[data-cursor-airspace] text')].map(node => node.textContent);
    cursor.paint(cursor.near({ atM: 20_000, heightM: 1500, snap: null })!, false);
    expect(rows()).toEqual(['R 99']);
    // Moving within the column keeps the rows as drawn.
    const chip = host.querySelector('[data-cursor-airspace] > g');
    cursor.paint(cursor.near({ atM: 20_000, heightM: 1800, snap: null })!, false);
    expect(host.querySelector('[data-cursor-airspace] > g')).toBe(chip);
    expect(cursor.describe(cursor.near({ atM: 20_000, heightM: 1500, snap: null })!)).toMatch(/, R 99$/);
    cursor.paint(cursor.near({ atM: 40_000, heightM: 1500, snap: null })!, false);
    expect(rows()).toEqual([]);
    cursor.paint(cursor.near({ atM: 20_000, heightM: 1500, snap: null })!, false);
    cursor.hide();
    expect(host.querySelector('[data-windgram-cursor]')!.getAttribute('visibility')).toBe('hidden');
    // A short strip holds one row: the rest are counted on it.
    const more = [...airspace, { tag: 'CTR', kind: 'ctl' as const, boxed: true, fromM: 0, toM: 40_000, floorM: null, ceilingM: 1000 }];
    const short = mountRouteSection(host, { ...input(columns), height: 100, airspace: more });
    short.paint(short.near({ atM: 20_000, heightM: 1500, snap: null })!, false);
    expect(rows()).toEqual(['R 99 +1']);
  });

  it('outlines the box at the cursor and leads its chip, hiding the outline below every floor', () => {
    const host = document.createElement('div');
    const columns = [column(0), column(20_000), column(40_000)];
    const airspace = [{ tag: 'TMA', kind: 'ctl' as const, boxed: true, fromM: 0, toM: 40_000, floorM: 1800, ceilingM: null },
      { tag: 'CTR', kind: 'ctl' as const, boxed: true, fromM: 0, toM: 30_000, floorM: null, ceilingM: 1000 }];
    const cursor = mountRouteSection(host, { ...input(columns), airspace });
    const outline = host.querySelector('[data-cursor-box]')!, rows = () => [...host.querySelectorAll('[data-cursor-airspace] text')].map(node => node.textContent);
    cursor.paint(cursor.near({ atM: 20_000, heightM: 1900, snap: null })!, false);
    expect(outline.getAttribute('visibility')).toBe('inherit');
    expect(rows()[0]).toBe('TMA');
    expect(host.querySelectorAll('[data-cursor-airspace] [data-hot]')).toHaveLength(1);
    expect(cursor.describe(cursor.near({ atM: 20_000, heightM: 1900, snap: null })!)).toMatch(/, TMA, CTR$/);
    cursor.paint(cursor.near({ atM: 20_000, heightM: 1400, snap: null })!, false);
    expect(outline.getAttribute('visibility')).toBe('hidden');
    expect(rows()[0]).toBe('CTR');
    cursor.paint(cursor.near({ atM: 20_000, heightM: 1900, snap: null })!, false);
    const rect = outline.querySelector('rect')!;
    expect(Number(rect.getAttribute('width'))).toBeGreaterThan(0);
    expect(outline.hasAttribute('data-nogo')).toBe(false);
    cursor.hide();
    expect(outline.getAttribute('visibility')).toBe('hidden');
    const nogo = mountRouteSection(host, { ...input(columns), airspace: [{ ...airspace[1]!, tag: 'R 1', kind: 'nogo' as const }] });
    nogo.paint(nogo.near({ atM: 20_000, heightM: 600, snap: null })!, false);
    expect(host.querySelector('[data-cursor-box]')!.hasAttribute('data-nogo')).toBe(true);
    expect(host.querySelector('[data-cursor-box]')!.hasAttribute('data-caution')).toBe(false);
    const caution = mountRouteSection(host, {
      ...input(columns),
      airspace: [
        { ...airspace[1]!, tag: 'PJE SKYDIVE', kind: 'danger' as const, floorM: null, ceilingM: 1000 },
        { ...airspace[0]!, tag: 'TMA', kind: 'ctl' as const, floorM: 1500, ceilingM: 2500 }
      ]
    });
    caution.paint(caution.near({ atM: 20_000, heightM: 600, snap: null })!, false);
    const cautionBox = host.querySelector('[data-cursor-box]')!;
    expect(cautionBox.hasAttribute('data-caution')).toBe(true);
    expect(cautionBox.hasAttribute('data-nogo')).toBe(false);
    caution.paint(caution.near({ atM: 20_000, heightM: 1900, snap: null })!, false);
    expect(cautionBox.hasAttribute('data-caution')).toBe(false);
  });

  it('notes the conservative 960 hPa floor on Route FL airspace tooltips and cursor description', () => {
    const host = document.createElement('div');
    const columns = [column(0), column(20_000), column(40_000)];
    const airspace = [
      { tag: 'TMA ANNECY C FL65', kind: 'ctl' as const, boxed: true, fromM: 0, toM: 40_000, floorM: 1400, ceilingM: 4110, flFloor: true },
      { tag: 'CTR ANNECY D SFC–FL65', kind: 'ctl' as const, boxed: true, fromM: 0, toM: 40_000, floorM: null, ceilingM: 1400 }
    ];
    const cursor = mountRouteSection(host, { ...input(columns), airspace });
    const pick = cursor.near({ atM: 20_000, heightM: 1600, snap: null })!;
    cursor.paint(pick, false);
    const titles = [...host.querySelectorAll('[data-cursor-airspace] title')].map(node => node.textContent);
    expect(titles).toEqual(['conservative floor (960 hPa)']);
    const description = cursor.describe(pick);
    expect(description).toContain('TMA ANNECY C FL65, conservative floor (960 hPa)');
    expect(description).toContain('CTR ANNECY D SFC–FL65');
    expect(description).not.toContain('CTR ANNECY D SFC–FL65, conservative floor');
  });

  it('assigns distinct <defs> IDs across multiple mounted route sections and matches every url(#...) reference', () => {
    const firstHost = document.createElement('div');
    const secondHost = document.createElement('div');
    const data: RouteSectionInput = {
      ...input([
        column(0, { covered: false }),
        column(20_000, { precipMmHr: 1.5, hazard: 'storm' }),
        column(40_000)
      ]),
      airspace: [
        { tag: 'CTR', kind: 'ctl', boxed: true, fromM: 0, toM: 20_000, floorM: null, ceilingM: 1200 },
        { tag: 'R 1', kind: 'nogo', boxed: true, fromM: 20_000, toM: 30_000, floorM: null, ceilingM: 1500 },
        { tag: 'D 1', kind: 'danger', boxed: true, fromM: 30_000, toM: 40_000, floorM: null, ceilingM: 1500 }
      ],
      airspaceUnknown: [[0, 10_000]]
    };
    mountRouteSection(firstHost, data);
    mountRouteSection(secondHost, data);

    const defsIds = (host: HTMLElement) => [...host.querySelectorAll('defs [id]')].map(node => node.id);
    const refs = (host: HTMLElement) => [...host.innerHTML.matchAll(/url\(#([^)]+)\)/g)].map(match => match[1]!);

    const firstIds = defsIds(firstHost), secondIds = defsIds(secondHost);
    expect(firstIds.length).toBeGreaterThanOrEqual(8);
    expect(secondIds).toHaveLength(firstIds.length);
    expect(firstIds.filter(id => secondIds.includes(id))).toEqual([]);

    for (const [host, ids] of [[firstHost, firstIds], [secondHost, secondIds]] as const) {
      const owned = new Set(ids);
      const used = refs(host);
      expect(used.length).toBeGreaterThanOrEqual(8);
      for (const ref of used) expect(owned.has(ref), `missing def for ${ref}`).toBe(true);
    }
  });
});
