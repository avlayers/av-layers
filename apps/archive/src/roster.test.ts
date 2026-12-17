import { describe, expect, it } from 'vitest';
import {
  canonicalCoordE5,
  compileCoordinateId,
  compilePublicDomainRoster,
  compileRightsClearedRoster,
  compileSpatialCellId,
  loadLatestStationRoster,
  PUBLIC_DOMAIN_STATION_NETWORKS,
  uploadPublicDomainStationRoster,
  type StationEpochInput
} from './roster.js';
import { createMemoryArchiveStore } from './storage.js';

const PUBLIC_LICENSE = { allowRetention: true, allowEvaluation: true, allowMlTraining: true, allowRedistribution: true };
const NO_RETENTION_LICENSE = { allowRetention: false, allowEvaluation: true, allowMlTraining: false, allowRedistribution: false };

describe('rights-cleared station roster compiler', () => {
  it('canonicalizes +180 to -180, generates lossless BigInt coordIds & 64-bit Morton spatial cells, and isolates source tables', () => {
    expect(canonicalCoordE5(40.123456, 180)).toEqual({ latE5: 4012346, lonE5: -18_000_000 });
    expect(canonicalCoordE5(-0, -0)).toEqual({ latE5: 0, lonE5: 0 });

    const id = compileCoordinateId(4012346, -18_000_000);
    expect(() => BigInt(id)).not.toThrow();
    expect(compileSpatialCellId(4012346, -18_000_000)).toMatch(/^[0-9a-f]{16}$/);

    const inputs: StationEpochInput[] = [
      {
        sourceNetwork: 'noaa_awc', stationId: 'KCHO', epochId: 'ep1', lat: 38.1386, lon: -78.4529,
        elevationM: 195, sensorHeightM: 10, gustWindowSeconds: 600,
        effectiveFrom: '2026-01-01T00:00:00.000Z', effectiveTo: null, isPrivate: false, license: PUBLIC_LICENSE
      },
      {
        sourceNetwork: 'igra', stationId: 'USM00072403', epochId: 'ep1', lat: 38.98, lon: -77.47,
        elevationM: 85, sensorHeightM: null, gustWindowSeconds: null,
        effectiveFrom: '2026-01-01T00:00:00.000Z', effectiveTo: null, isPrivate: false, license: PUBLIC_LICENSE
      },
      {
        sourceNetwork: 'restricted_net', stationId: 'SYN1', epochId: 'ep1', lat: 39.0, lon: -78.0,
        elevationM: 300, sensorHeightM: 10, gustWindowSeconds: 600,
        effectiveFrom: '2026-01-01T00:00:00.000Z', effectiveTo: null, isPrivate: false, license: NO_RETENTION_LICENSE
      }
    ];

    const compiled = compileRightsClearedRoster(inputs);
    expect(compiled.rejectedCount).toBe(1);
    expect(compiled.coords).toHaveLength(2);
    expect(Object.keys(compiled.sources)).toEqual(['igra', 'noaa_awc']);
    expect(compiled.rosterHash).toMatch(/^[0-9a-f]{64}$/);
    // Deterministic across input permutation
    expect(compileRightsClearedRoster([...inputs].reverse()).rosterHash).toBe(compiled.rosterHash);
  });

  it('rejects private pins and inverted station epoch intervals', () => {
    expect(() => compileRightsClearedRoster([{
      sourceNetwork: 'private', stationId: 'home', epochId: 'ep1', lat: 38.1, lon: -78.4,
      elevationM: 100, sensorHeightM: 10, gustWindowSeconds: 60,
      effectiveFrom: '2026-01-01T00:00:00.000Z', effectiveTo: null, isPrivate: true as unknown as false, license: PUBLIC_LICENSE
    }])).toThrow();

    expect(() => compileRightsClearedRoster([{
      sourceNetwork: 'noaa_awc', stationId: 'KCHO', epochId: 'bad', lat: 38.1, lon: -78.4,
      elevationM: 100, sensorHeightM: 10, gustWindowSeconds: 60,
      effectiveFrom: '2026-06-01T00:00:00.000Z', effectiveTo: '2026-01-01T00:00:00.000Z', isPrivate: false, license: PUBLIC_LICENSE
    }])).toThrow('Invalid station epoch interval');

    // Pole longitudes canonicalize to lonE5=0
    expect(canonicalCoordE5(-90, 139.27)).toEqual({ latE5: -9_000_000, lonE5: 0 });
    expect(canonicalCoordE5(90, -45)).toEqual({ latE5: 9_000_000, lonE5: 0 });

    // Duplicate and overlapping station epochs reject
    const base: StationEpochInput = {
      sourceNetwork: 'noaa_awc', stationId: 'KCHO', epochId: 'ep1', lat: 38.1, lon: -78.4,
      elevationM: 100, sensorHeightM: 10, gustWindowSeconds: 60,
      effectiveFrom: '2026-01-01T00:00:00.000Z', effectiveTo: '2026-06-01T00:00:00.000Z', isPrivate: false, license: PUBLIC_LICENSE
    };
    expect(() => compileRightsClearedRoster([base, base])).toThrow('Duplicate station epoch');
    expect(() => compileRightsClearedRoster([base, { ...base, epochId: 'ep2', effectiveFrom: '2026-05-01T00:00:00.000Z', effectiveTo: null }])).toThrow('Overlapping station epochs');
  });

  it('filters strictly to rights-cleared public-domain networks and uploads canonical stations-active.json', async () => {
    const publicStations: StationEpochInput[] = PUBLIC_DOMAIN_STATION_NETWORKS.map((network, i) => ({
      sourceNetwork: network,
      stationId: `ST${i + 1}`,
      epochId: 'ep1',
      lat: 38 + i * 0.1,
      lon: -120 - i * 0.1,
      elevationM: 500 + i * 100,
      sensorHeightM: 10,
      gustWindowSeconds: 600,
      effectiveFrom: '2026-01-01T00:00:00.000Z',
      effectiveTo: null,
      isPrivate: false,
      license: PUBLIC_LICENSE
    }));
    const restrictedStations: StationEpochInput[] = [
      {
        sourceNetwork: 'synoptic',
        stationId: 'SYN01',
        epochId: 'ep1',
        lat: 39.5,
        lon: -105.5,
        elevationM: 1600,
        sensorHeightM: 10,
        gustWindowSeconds: 600,
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        effectiveTo: null,
        isPrivate: false,
        license: PUBLIC_LICENSE
      },
      {
        sourceNetwork: 'ambient',
        stationId: 'AMB01',
        epochId: 'ep1',
        lat: 40.0,
        lon: -105.0,
        elevationM: 1700,
        sensorHeightM: 10,
        gustWindowSeconds: 600,
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        effectiveTo: null,
        isPrivate: false,
        license: PUBLIC_LICENSE
      },
      {
        sourceNetwork: 'awc',
        stationId: 'KNO_REDIST',
        epochId: 'ep1',
        lat: 38.9,
        lon: -77.5,
        elevationM: 90,
        sensorHeightM: 10,
        gustWindowSeconds: 600,
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        effectiveTo: null,
        isPrivate: false,
        license: { allowRetention: true, allowEvaluation: true, allowMlTraining: false, allowRedistribution: false }
      }
    ];

    const compiled = compilePublicDomainRoster([...restrictedStations, ...publicStations]);
    expect(compiled.acceptedInputs).toHaveLength(PUBLIC_DOMAIN_STATION_NETWORKS.length);
    expect(compiled.rejectedByNetwork).toBe(2);
    expect(compiled.rejectedByLicense).toBe(1);
    expect(compiled.rejectedCount).toBe(3);
    expect(Object.keys(compiled.compiled.sources).sort()).toEqual([...PUBLIC_DOMAIN_STATION_NETWORKS].sort());

    const store = createMemoryArchiveStore();
    const first = await uploadPublicDomainStationRoster({
      archiveStore: store,
      environment: 'production',
      inputs: [...restrictedStations, ...publicStations]
    });
    expect(first.key).toBe(`rosters/v1/production/stations/${first.sha256}.json`);
    expect(first.revision).toBe(1);
    expect(first.written).toBe(true);
    expect(first.acceptedCount).toBe(PUBLIC_DOMAIN_STATION_NETWORKS.length);
    expect(first.rejectedByNetwork).toBe(2);
    expect(first.rejectedByLicense).toBe(1);

    // loadLatestStationRoster resolves revision 1 cleanly and matches rosterHash.
    const loaded1 = await loadLatestStationRoster(store, 'production');
    expect(loaded1).not.toBeNull();
    expect(loaded1!.revision).toBe(1);
    expect(loaded1!.stations).toHaveLength(PUBLIC_DOMAIN_STATION_NETWORKS.length);
    expect(compileRightsClearedRoster(loaded1!.stations).rosterHash).toBe(first.rosterHash);

    // Re-uploading the same stations in reversed order is idempotent (no new revision).
    const second = await uploadPublicDomainStationRoster({
      archiveStore: store,
      environment: 'production',
      inputs: [...publicStations].reverse()
    });
    expect(second.written).toBe(false);
    expect(second.revision).toBe(1);
    expect(second.sha256).toBe(first.sha256);

    // Uploading a second, different roster advances revision to 2 without 412 bricking.
    const updatedStations: StationEpochInput[] = [
      ...publicStations,
      {
        sourceNetwork: 'awc',
        stationId: 'KNEW',
        epochId: 'ep1',
        lat: 41.2,
        lon: -111.9,
        elevationM: 1400,
        sensorHeightM: 10,
        gustWindowSeconds: 600,
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        effectiveTo: null,
        isPrivate: false,
        license: PUBLIC_LICENSE
      }
    ];
    const third = await uploadPublicDomainStationRoster({
      archiveStore: store,
      environment: 'production',
      inputs: updatedStations
    });
    expect(third.written).toBe(true);
    expect(third.revision).toBe(2);
    expect(third.rosterHash).not.toBe(first.rosterHash);

    const loaded2 = await loadLatestStationRoster(store, 'production');
    expect(loaded2).not.toBeNull();
    expect(loaded2!.revision).toBe(2);
    expect(loaded2!.stations).toHaveLength(PUBLIC_DOMAIN_STATION_NETWORKS.length + 1);
    expect(compileRightsClearedRoster(loaded2!.stations).rosterHash).toBe(third.rosterHash);

    // Updating a station's epoch/metadata at unchanged coordinates keeps rosterHash identical
    // while advancing revision cleanly without a 412 conflict.
    const rotatedEpochStations: StationEpochInput[] = updatedStations.map(s =>
      s.stationId === 'KNEW'
        ? { ...s, epochId: 'ep2', gustWindowSeconds: 3600, effectiveFrom: '2026-06-01T00:00:00.000Z' }
        : s
    );
    const fourth = await uploadPublicDomainStationRoster({
      archiveStore: store,
      environment: 'production',
      inputs: rotatedEpochStations
    });
    expect(fourth.written).toBe(true);
    expect(fourth.revision).toBe(3);
    expect(fourth.rosterHash).toBe(third.rosterHash);
    expect(fourth.sha256).not.toBe(third.sha256);
    const loaded3 = await loadLatestStationRoster(store, 'production');
    expect(loaded3!.revision).toBe(3);
    expect(loaded3!.stations.find(s => s.stationId === 'KNEW')?.gustWindowSeconds).toBe(3600);

    // Legacy fallback: reads stations-active.json when no revision pointer exists.
    store.raw.set('rosters/v1/staging/stations-active.json', {
      bytes: Buffer.from(JSON.stringify(publicStations.slice(0, 1))),
      etag: 'legacy'
    });
    const legacy = await loadLatestStationRoster(store, 'staging');
    expect(legacy).not.toBeNull();
    expect(legacy!.revision).toBeNull();
    expect(legacy!.stations).toHaveLength(1);

    // Empty public-domain result throws instead of uploading an empty roster.
    await expect(uploadPublicDomainStationRoster({
      archiveStore: store,
      environment: 'staging',
      inputs: restrictedStations
    })).rejects.toThrow('empty');
  });
});
