import { describe, expect, it, vi } from 'vitest';
import {
  archiveStationObservations,
  normalizeAndDeduplicateObservations,
  readArchivedObservations,
  type RawStationObservation
} from './station-obs.js';
import type { StationEpochInput } from './roster.js';
import { createMemoryArchiveStore } from './storage.js';

const PUBLIC_LICENSE = { allowRetention: true, allowEvaluation: true, allowMlTraining: true, allowRedistribution: true };

const ROSTER: StationEpochInput[] = [
  {
    sourceNetwork: 'awc',
    stationId: 'KDEN',
    epochId: 'kden-ep1',
    lat: 39.8561,
    lon: -104.6737,
    elevationM: 1655,
    sensorHeightM: 10,
    gustWindowSeconds: 600,
    effectiveFrom: '2026-01-01T00:00:00.000Z',
    effectiveTo: null,
    isPrivate: false,
    license: PUBLIC_LICENSE
  },
  {
    sourceNetwork: 'raws',
    stationId: 'RWS01',
    epochId: 'rws01-ep1',
    lat: 40.02,
    lon: -105.35,
    elevationM: 2200,
    sensorHeightM: 6,
    gustWindowSeconds: 3600,
    effectiveFrom: '2026-01-01T00:00:00.000Z',
    effectiveTo: null,
    isPrivate: false,
    license: PUBLIC_LICENSE
  },
  // Non-redistributable station in roster must be filtered out by compilePublicDomainRoster.
  {
    sourceNetwork: 'awc',
    stationId: 'KNO_REDIST',
    epochId: 'knr-ep1',
    lat: 39.0,
    lon: -105.0,
    elevationM: 1500,
    sensorHeightM: 10,
    gustWindowSeconds: 600,
    effectiveFrom: '2026-01-01T00:00:00.000Z',
    effectiveTo: null,
    isPrivate: false,
    license: { allowRetention: true, allowEvaluation: true, allowMlTraining: false, allowRedistribution: false }
  }
];

describe('public-domain station observation archiver', () => {
  it('normalizes wind vectors/units, requires explicit public-domain network, enforces rights-cleared roster, and deduplicates revisions', () => {
    const raw: RawStationObservation[] = [
      // AWC METAR shape with explicit sourceNetwork
      {
        sourceNetwork: 'awc',
        icaoId: 'KDEN',
        obsTime: 1797264000, // 2026-12-14T16:00:00.000Z
        wspd: 10,
        wdir: 270,
        wgst: 20,
        temp: 12.5,
        dewp: -2.0,
        revision: 1,
        receivedAt: '2026-12-14T16:02:00.000Z'
      },
      // Higher revision for the exact same observation time (different ISO formatting)
      {
        sourceNetwork: 'awc',
        stationId: 'KDEN',
        observedAt: '2026-12-14T16:00:00Z',
        windSpeedMps: 6,
        windDirDeg: 180, // south wind -> u = 0, v = +6
        gustMps: 11.5,
        tempC: 12.8,
        dewpointC: -1.8,
        revision: 2,
        receivedAt: '2026-12-14T16:05:00.000Z'
      },
      // Missing sourceNetwork even with icaoId -> must NOT infer 'awc'
      {
        icaoId: 'KDEN',
        obsTime: '2026-12-14T17:00:00.000Z',
        wspd: 8,
        wdir: 270
      },
      // RAWS observation in km/h
      {
        sourceNetwork: 'raws',
        stationId: 'RWS01',
        observedAt: '2026-12-14T17:00:00.000Z',
        windSpeedKmh: 18, // 5 m/s
        windDirDeg: 0, // north wind -> u = 0, v = -5
        gustKmh: 36, // 10 m/s
        tempC: 8,
        dewpointC: -5
      },
      // Commercial/restricted network -> rejected
      {
        sourceNetwork: 'synoptic',
        stationId: 'SYN99',
        observedAt: '2026-12-14T16:00:00.000Z',
        windSpeedMps: 4,
        windDirDeg: 90,
        gustMps: 8
      },
      // Non-redistributable station in roster -> rejectedUnmapped
      {
        sourceNetwork: 'awc',
        stationId: 'KNO_REDIST',
        observedAt: '2026-12-14T16:00:00.000Z',
        windSpeedMps: 4,
        windDirDeg: 90
      },
      // Public network but station not in active roster -> rejectedUnmapped
      {
        sourceNetwork: 'awc',
        stationId: 'KUNKNOWN',
        observedAt: '2026-12-14T16:00:00.000Z',
        windSpeedMps: 4,
        windDirDeg: 90
      },
      // Out-of-bounds physical value -> qcPassed = false
      {
        sourceNetwork: 'raws',
        stationId: 'RWS01',
        observedAt: '2026-12-14T18:00:00.000Z',
        windSpeedMps: 150,
        windDirDeg: 90,
        gustMps: 180
      }
    ];

    const out = normalizeAndDeduplicateObservations(raw, {
      nowUtc: '2026-12-14T18:10:00.000Z',
      rosterStations: ROSTER
    });

    expect(out.rejectedByNetwork).toBe(2); // synoptic + missing sourceNetwork
    expect(out.rejectedUnmapped).toBe(2); // KNO_REDIST + KUNKNOWN
    expect(out.rejectedInvalid).toBe(0);
    expect(out.deduplicatedCount).toBe(1);
    expect(out.records).toHaveLength(3);

    const kden = out.records[0]!;
    expect(kden.stationId).toBe('KDEN');
    expect(kden.epochId).toBe('kden-ep1');
    expect(kden.revision).toBe(2);
    expect(kden.windUMps).toBe(0);
    expect(kden.windVMps).toBe(6);
    expect(kden.gustMps).toBe(11.5);
    expect(kden.gustWindowSeconds).toBe(600);
    expect(kden.qcPassed).toBe(true);

    const rawsOk = out.records[1]!;
    expect(rawsOk.stationId).toBe('RWS01');
    expect(rawsOk.windUMps).toBe(0);
    expect(rawsOk.windVMps).toBe(-5);
    expect(rawsOk.gustMps).toBe(10);
    expect(rawsOk.gustWindowSeconds).toBe(3600);
    expect(rawsOk.qcPassed).toBe(true);

    const rawsBadQc = out.records[2]!;
    expect(rawsBadQc.qcPassed).toBe(false);

    // Explicit empty rosterStations still enforces membership and rejects all records.
    const emptyRosterOut = normalizeAndDeduplicateObservations(
      [{ sourceNetwork: 'awc', stationId: 'KDEN', observedAt: '2026-12-14T16:00:00.000Z', windSpeedMps: 5, windDirDeg: 90 }],
      { nowUtc: '2026-12-14T18:10:00.000Z', rosterStations: [] }
    );
    expect(emptyRosterOut.records).toHaveLength(0);
    expect(emptyRosterOut.rejectedUnmapped).toBe(1);
  });

  it.each(['one batch', 'separate parts'])('selects revisions and retractions at the receipt cutoff in %s', async layout => {
    const archiveStore = createMemoryArchiveStore();
    const write = (inputs: RawStationObservation[]) => archiveStationObservations({
      archiveStore, environment: 'production', rosterStations: ROSTER, inputs
    });
    const read = (truthCutoffUtc?: string) => readArchivedObservations(archiveStore, 'production', ['2026-12-14'], { truthCutoffUtc });
    const original = { sourceNetwork: 'awc', stationId: 'KDEN', observedAt: '2026-12-14T16:00:00Z',
      receivedAt: '2026-12-14T16:02:00Z', revision: 1, gustMps: 6 };
    const update = { ...original, receivedAt: '2026-12-14T16:04:00Z', gustMps: 7 };
    const correction = { ...original, receivedAt: '2026-12-14T16:05:00Z', revision: 2, gustMps: 8 };
    const retraction = { ...correction, receivedAt: '2026-12-14T16:06:00Z', revision: 3, retracted: true };
    const batch = [original, update, correction, retraction];
    if (layout === 'one batch') {
      expect(await write([...batch, original])).toMatchObject({ archivedCount: 4, deduplicatedCount: 1 });
      expect((await write(batch.reverse())).partitions[0]?.written).toBe(false);
    } else {
      for (const row of batch) await write([row]);
    }
    expect(await read('2026-12-14T16:01:59Z')).toEqual([]);
    expect(await read('2026-12-14T16:03:00Z')).toMatchObject([{ revision: 1, gustMps: 6 }]);
    expect(await read(update.receivedAt)).toMatchObject([{ revision: 1, gustMps: 7 }]);
    expect(await read(correction.receivedAt)).toMatchObject([{ revision: 2, gustMps: 8 }]);
    expect(await read(retraction.receivedAt)).toMatchObject([{ revision: 3, retracted: true }]);
    expect(await read()).toEqual(await read(retraction.receivedAt));
    await expect(read('invalid')).rejects.toThrow();
  });

  it('splits a dense day at reader limits and reassembles every observation on retry', async () => {
    const archiveStore = createMemoryArchiveStore();
    const first = Date.parse('2026-12-14T00:00:00Z') / 1000;
    const feed = JSON.stringify(Array.from({ length: 80_000 }, (_, i) => ({
      icaoId: 'K' + Math.floor(i / 20), obsTime: first + (i % 20) * 3600, wspd: 10, wdir: 270
    })));
    const write = () => archiveStationObservations({
      archiveStore, environment: 'production', nowUtc: '2026-12-14T23:59:00Z',
      sources: [{ network: 'awc', url: 'https://example.test/dense.json' }], fetchFn: async () => new Response(feed)
    });
    const { partitions, archivedCount } = await write();
    expect(archivedCount).toBe(80_000);
    expect(partitions.length).toBeGreaterThan(1);
    expect(partitions.every(p => p.written && p.dateUtc === '2026-12-14')).toBe(true);
    const retry = await write();
    expect(retry.partitions).toEqual(partitions.map(p => ({ ...p, written: false })));
    const records = await readArchivedObservations(archiveStore, 'production', ['2026-12-14']);
    expect(records).toHaveLength(80_000);
    expect(records.at(-1)?.observedAt).toBe('2026-12-14T19:00:00.000Z');
  });

  it('fetches via injectable fetch with bounded concurrency, retries transient 5xx, isolates per-source failures, and round-trips Zstd', async () => {
    const store = createMemoryArchiveStore();
    let inFlight = 0;
    let peakInFlight = 0;
    let awcAttempts = 0;

    const mockFetch = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 5));
      inFlight--;
      const url = String(input);
      if (url.includes('awc')) {
        awcAttempts++;
        if (awcAttempts === 1) {
          return new Response('temporary outage', { status: 503 });
        }
        return new Response(JSON.stringify([
          {
            icaoId: 'KDEN',
            obsTime: '2026-12-14T23:00:00.000Z',
            wspd: 10,
            wdir: 270,
            wgst: 18,
            temp: 5,
            dewp: -4
          },
          {
            icaoId: 'KDEN',
            obsTime: '2026-12-15T00:00:00.000Z',
            wspd: 12,
            wdir: 270,
            wgst: 22,
            temp: 4,
            dewp: -5
          }
        ]), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('iem')) {
        return new Response('not found', { status: 404 });
      }
      return new Response(JSON.stringify({
        observations: [
          {
            stationId: 'RWS01',
            observedAt: '2026-12-14T23:00:00.000Z',
            windSpeedMps: 5,
            windDirDeg: 180,
            gustMps: 9.5
          }
        ]
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;

    const result = await archiveStationObservations({
      archiveStore: store,
      environment: 'production',
      sources: [
        { network: 'awc', url: 'https://example.test/awc.json' },
        { network: 'raws', url: 'https://example.test/raws.json' },
        { network: 'iem', url: 'https://example.test/iem.json' },
        { network: 'commercial_restricted', url: 'https://example.test/blocked.json' }
      ],
      rosterStations: ROSTER,
      fetchFn: mockFetch,
      concurrency: 1,
      timeoutMs: 5000,
      maxFetchAttempts: 2,
      retryBaseDelayMs: 1,
      nowUtc: '2026-12-15T00:05:00.000Z'
    });

    expect(peakInFlight).toBe(1);
    expect(awcAttempts).toBe(2); // retried 503 once and succeeded
    expect(result.sourceFailures).toHaveLength(1);
    expect(result.sourceFailures[0]!.network).toBe('iem');
    expect(result.rejectedByNetwork).toBe(1);
    expect(result.archivedCount).toBe(3);
    expect(result.partitions).toHaveLength(2);
    expect(result.partitions[0]!.dateUtc).toBe('2026-12-14');
    expect(result.partitions[0]!.count).toBe(2);
    expect(result.partitions[0]!.written).toBe(true);
    expect(result.partitions[1]!.dateUtc).toBe('2026-12-15');
    expect(result.partitions[1]!.count).toBe(1);

    // Rejects non-https URLs.
    await expect(archiveStationObservations({
      archiveStore: store,
      environment: 'production',
      sources: [{ network: 'awc', url: 'http://insecure.example/awc.json' }],
      fetchFn: mockFetch
    })).rejects.toThrow('https');

    // Re-running with identical data is idempotent (written === false).
    const rerun = await archiveStationObservations({
      archiveStore: store,
      environment: 'production',
      sources: [
        { network: 'awc', url: 'https://example.test/awc.json' },
        { network: 'raws', url: 'https://example.test/raws.json' }
      ],
      rosterStations: ROSTER,
      fetchFn: mockFetch,
      concurrency: 2,
      nowUtc: '2026-12-15T00:05:00.000Z'
    });
    expect(rerun.partitions.every(p => !p.written)).toBe(true);

    // Round-trip read returns all 3 deduplicated ObservationRecords and validates datesUtc.
    const readBack = await readArchivedObservations(store, 'production', ['2026-12-14', '2026-12-15']);
    expect(readBack).toHaveLength(3);
    expect(readBack.map(r => `${r.stationId}@${r.observedAt}`)).toEqual([
      'KDEN@2026-12-14T23:00:00.000Z',
      'RWS01@2026-12-14T23:00:00.000Z',
      'KDEN@2026-12-15T00:00:00.000Z'
    ]);
    await expect(readArchivedObservations(store, 'production', ['2026-02-30'])).rejects.toThrow('Invalid UTC date');
  });
});
