import { describe, expect, it } from 'vitest';
import { buildIdTime, historyKeys, historyPrefix, historyRuns, safeId } from './history.ts';

const id = (stamp: string, n: number) => `${stamp}Z-00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

describe('launch history keys and complete-run counting', () => {
  it('validates build IDs and rejects malformed timestamps', () => {
    const valid = id('20261227T063015', 1);
    expect(safeId(valid)).toBe(true);
    expect(buildIdTime(valid)).toBe(Date.parse('2026-12-27T06:30:15.000Z'));
    expect(historyPrefix('gfs')).toBe('history/v1/gfs/');
    expect(historyKeys('gfs', valid)).toEqual({
      file: `history/v1/gfs/${valid}.bin`,
      manifest: `history/v1/gfs/${valid}.json.gz`,
      withdrawn: `history/v1/gfs/${valid}.withdrawn`
    });
    for (const bad of [
      'not-a-build',
      '20261227T063015Z-AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA',
      id('20260230T000000', 2),
      id('20261301T000000', 3),
      id('20261201T250000', 4)
    ]) expect(() => buildIdTime(bad)).toThrow();
  });

  it('counts only complete non-withdrawn pairs (Fixture 1), oldest first, regardless of input order', () => {
    const a = id('20261227T000000', 1), b = id('20261227T010000', 2), c = id('20261227T020000', 3), d = id('20261227T030000', 4);
    const e = id('20261226T180000', 5);
    const counter = historyRuns('gfs');
    for (const key of [
      historyKeys('gfs', a).manifest,
      historyKeys('gfs', b).file,
      historyKeys('gfs', c).withdrawn,
      historyKeys('gfs', c).file,
      historyKeys('gfs', c).manifest,
      historyKeys('gfs', d).manifest,
      historyKeys('gfs', a).file,
      historyKeys('gfs', a).file,
      historyKeys('gfs', e).file,
      historyKeys('gfs', e).manifest
    ]) counter.add(key);
    expect(counter.runs()).toEqual([
      { buildId: e, created: '2026-12-26T18:00:00.000Z' },
      { buildId: a, created: '2026-12-27T00:00:00.000Z' }
    ]);
  });

  it('omits a trailing run on a truncated listing when .withdrawn could follow (Fixture 2), but keeps it when untruncated or superseded', () => {
    const a = id('20261227T000000', 1), b = id('20261227T010000', 2), c = id('20261227T020000', 3);
    // Only B across pages 4 and 5, truncated before B.withdrawn on page 6 -> empty list.
    const lone = historyRuns('gfs');
    lone.add(historyKeys('gfs', b).file);
    lone.add(historyKeys('gfs', b).manifest);
    expect(lone.runs(false)).toEqual([]);
    expect(lone.runs(true)).toEqual([{ buildId: b, created: '2026-12-27T01:00:00.000Z' }]);

    // A precedes B; B followed by malformed key sorting before .withdrawn -> A kept, B withheld.
    const withEarlier = historyRuns('gfs');
    for (const key of [
      historyKeys('gfs', a).file, historyKeys('gfs', a).manifest,
      historyKeys('gfs', b).file, historyKeys('gfs', b).manifest,
      `history/v1/gfs/${b}.meta`
    ]) withEarlier.add(key);
    expect(withEarlier.runs(false)).toEqual([{ buildId: a, created: '2026-12-27T00:00:00.000Z' }]);

    // Once a key past B.withdrawn appears (e.g. C.bin), B can no longer be withdrawn on a later page.
    withEarlier.add(historyKeys('gfs', c).file);
    expect(withEarlier.runs(false)).toEqual([
      { buildId: a, created: '2026-12-27T00:00:00.000Z' },
      { buildId: b, created: '2026-12-27T01:00:00.000Z' }
    ]);
  });

  it('ignores malformed keys, wrong prefixes, and invalid dates', () => {
    const good = id('20261227T000000', 1), badDate = id('20260230T000000', 2);
    const counter = historyRuns('gfs');
    for (const key of [
      `history/v1/ecmwf/${good}.bin`, `history/v1/ecmwf/${good}.json.gz`,
      `history/v1/gfs/sub/${good}.bin`, `history/v1/gfs/sub/${good}.json.gz`,
      `history/v1/gfs/${good}/file.bin`, `history/v1/gfs/${good}.bin.tmp`,
      `history/v1/gfs/${good}.json`, `history/v1/gfs/${good}.json.gz.bak`,
      `history/v1/gfs/${good}.withdrawn.bak`, `history/v1/gfs/${good}.extra.bin`,
      'history/v1/gfs/stray', 'history/v1/gfs/.bin', 'history/v1/gfs/not-a-build.bin', 'history/v1/gfs/not-a-build.json.gz',
      `history/v1/gfs/${badDate}.bin`, `history/v1/gfs/${badDate}.json.gz`
    ]) counter.add(key);
    expect(counter.runs()).toEqual([]);
  });
});
